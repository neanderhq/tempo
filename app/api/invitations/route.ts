import { createHash, randomBytes } from 'node:crypto';
import { and, eq, notExists, or, sql } from 'drizzle-orm';
import { auth } from '../../lib/auth';
import { getDatabase, type Database } from '../../db';
import { appOrigin, canAdmitInvitation, queueMail } from '../../lib/jobs';
import { authVerification, companyInvitations, members, teams } from '../../db/schema';
import { assertSameOrigin, jsonError, jsonOk, logRouteFailure, readJson, requireActor, requireRole, routeDatabaseError, runRoute, type Actor } from '../../lib/api';

function hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }

const invitationFields = {
  id: companyInvitations.id,
  email: companyInvitations.email,
  role: companyInvitations.role,
  managerId: companyInvitations.managerId,
  teamId: companyInvitations.teamId,
  status: companyInvitations.status,
  expiresAt: companyInvitations.expiresAt,
  acceptedAt: companyInvitations.acceptedAt,
  createdAt: companyInvitations.createdAt,
};

function invitationScope(actor: Actor) {
  return and(
    eq(companyInvitations.companyId, actor.companyId),
    // Manager submissions become visible here only after the recipient joins.
    actor.role === 'manager' ? and(
      eq(companyInvitations.managerId, actor.memberId),
      or(eq(companyInvitations.mailboxOnly, false), eq(companyInvitations.status, 'accepted')),
    ) : undefined,
  );
}

function canReplace(db: Pick<Database, 'select'>, actor: Actor) {
  const verification = db.select({ id: authVerification.id }).from(authVerification)
    .where(eq(authVerification.id, sql`'tempo-invite:' || ${companyInvitations.id}`));
  return sql<boolean>`(${and(
    eq(companyInvitations.status, 'pending'),
    actor.role === 'manager' ? eq(companyInvitations.role, 'member') : undefined,
    notExists(verification),
  )})`;
}

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const invitations = await db.select({
      ...invitationFields,
      canReplace: canReplace(db, actor),
    }).from(companyInvitations).where(invitationScope(actor));
    return jsonOk(invitations);
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const body = await readJson<{ action?: 'create' | 'accept' | 'replace'; invitationId?: string; token?: string; email?: string; role?: 'admin' | 'manager' | 'member'; managerId?: string | null; teamId?: string | null }>(request);
    if (body.action === 'accept') {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session || !body.token) return jsonError('Sign in and invitation token are required.', 401);
      const { db } = getDatabase();
      const invitationHash = hashToken(body.token);
      return db.transaction(async (tx) => {
        const [invitation] = await tx.select().from(companyInvitations).where(and(
          eq(companyInvitations.tokenHash, invitationHash), eq(companyInvitations.status, 'pending'),
        )).for('update').limit(1);
        if (!invitation || invitation.expiresAt < new Date()) return jsonError('Invitation is invalid or expired.', 410);
        if (invitation.email.toLowerCase() !== session.user.email.toLowerCase()) return jsonError('This invitation was issued to a different email address.', 403);
        const [member] = await tx.insert(members).values({
          companyId: invitation.companyId, userId: session.user.id, role: invitation.role,
          managerId: invitation.managerId, teamId: invitation.teamId, invitedAt: new Date(),
        }).onConflictDoNothing().returning();
        await tx.update(companyInvitations).set({ status: 'accepted', acceptedAt: new Date() }).where(eq(companyInvitations.id, invitation.id));
        await tx.delete(authVerification).where(eq(authVerification.id, `tempo-invite:${invitation.id}`));
        return jsonOk({ member }, 201);
      });
    }
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const replacing = body.action === 'replace';
    const replacementId = replacing && typeof body.invitationId === 'string' ? body.invitationId : '';
    if (replacing && !replacementId) return jsonError('Invitation id is required.');
    if (!replacing && !body.email?.includes('@')) return jsonError('A valid invitation email is required.');
    if (!replacing && actor.role === 'manager' && body.role && body.role !== 'member') return jsonError('Managers may only invite members.', 403);
    const managerSubmission = !replacing && actor.role === 'manager';
    const acknowledged = () => jsonOk({ message: 'Invitation request received.' }, 202);
    return db.transaction(async (tx) => {
      if (!await canAdmitInvitation(tx, actor.companyId)) {
        return managerSubmission ? acknowledged() : jsonError('Too many invitations. Try again in a minute.', 429);
      }
      let previous: typeof companyInvitations.$inferSelect | undefined;
      if (replacementId) {
        [previous] = await tx.select().from(companyInvitations)
          .where(and(eq(companyInvitations.id, replacementId), invitationScope(actor))).for('update');
        if (!previous) return jsonError('Invitation not found.', 404);
        const [revoked] = await tx.update(companyInvitations).set({ status: 'revoked' })
          .where(and(eq(companyInvitations.id, previous.id), canReplace(tx, actor))).returning({ id: companyInvitations.id });
        if (!revoked) return jsonError('This invitation cannot be replaced.', 409);
      }
      const token = randomBytes(32).toString('base64url');
      const proof = randomBytes(32).toString('base64url');
      const acceptPath = `/invite/${token}`;
      const { email, role, managerId, teamId } = previous ?? {
        email: body.email!.trim().toLowerCase(),
        role: body.role ?? 'member',
        managerId: body.managerId ?? (actor.role === 'manager' ? actor.memberId : null),
        teamId: body.teamId ?? null,
      };
      // Check references before the insert so a pending-email conflict cannot mask an invalid assignment.
      if (managerSubmission) {
        const [manager] = await tx.select({ id: members.id }).from(members)
          .where(and(eq(members.companyId, actor.companyId), eq(members.id, managerId ?? actor.memberId))).for('key share');
        if (!manager) return jsonError('A referenced record does not exist in this company.');
        if (teamId !== null) {
          const [team] = await tx.select({ id: teams.id }).from(teams)
            .where(and(eq(teams.companyId, actor.companyId), eq(teams.id, teamId))).for('key share');
          if (!team) return jsonError('A referenced record does not exist in this company.');
        }
      }
      const [created] = await tx.insert(companyInvitations).values({
        companyId: actor.companyId, email, role, managerId, teamId,
        mailboxOnly: previous?.mailboxOnly ?? managerSubmission,
        tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 7 * 86_400_000),
      }).returning(invitationFields);
      await tx.insert(authVerification).values({
        id: `tempo-invite:${created.id}`, identifier: 'tempo-invite:' + hashToken(proof),
        value: created.id, expiresAt: created.expiresAt,
      });
      await queueMail(tx, { companyId: actor.companyId, kind: 'invitation', eventKey: `invitation:${created.id}`, payload: { to: created.email, subject: 'You have been invited to Tempo', text: 'You have been invited to join a Tempo workspace. The invitation expires in 7 days.', link: `${appOrigin()}${acceptPath}#proof=${proof}`, invitationId: created.id } });
      return managerSubmission ? acknowledged() : jsonOk({ invitation: created, token, acceptPath }, 201);
    }).catch((error: unknown) => {
      const databaseError = routeDatabaseError(error);
      if (databaseError?.sqlState !== '23505' || databaseError.constraint !== 'company_invitations_company_email_pending') throw error;
      const errorId = logRouteFailure(databaseError.sqlState);
      if (managerSubmission) return acknowledged();
      const response = jsonError('An invitation is already pending.', 409);
      response.headers.set('x-error-id', errorId);
      return response;
    });
  });
}
