import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { auth } from '../../lib/auth';
import { getDatabase } from '../../db';
import { mailConfigured } from '../../lib/email';
import { audit, type Tx } from '../../lib/timesheet';
import { appOrigin, canAdmitInvitation, queueMail } from '../../lib/jobs';
import { authUser, authVerification, companies, companyInvitations, deliveryJobs, members, teams } from '../../db/schema';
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

// Send again, private link and cancel: for every invitation nobody has used yet, also after it ran out.
function canReplace(actor: Actor) {
  return sql<boolean>`(${and(
    eq(companyInvitations.status, 'pending'),
    actor.role === 'manager' ? eq(companyInvitations.role, 'member') : undefined,
  )})`;
}

const proofId = (invitationId: string) => `tempo-invite:${invitationId}`;

/** Ends an invitation's link: nobody can join with it, and an email that has not left yet stays here. */
async function endLink(tx: Tx, invitationIds: string[]) {
  if (!invitationIds.length) return;
  await tx.delete(authVerification).where(inArray(authVerification.id, invitationIds.map(proofId)));
  await tx.update(deliveryJobs).set({ status: 'cancelled', lastError: 'No longer needed' }).where(and(
    inArray(deliveryJobs.eventKey, invitationIds.map((id) => `invitation:${id}`)),
    inArray(deliveryJobs.status, ['pending', 'retry', 'failed', 'not_configured']), isNull(deliveryJobs.managedRequest),
  ));
}

// What the list says about the email. "link" means somebody made a private link instead.
// A private link starts the seven days again, so it runs out later than the emailed one would have.
const madeLink = ({ createdAt, expiresAt }: { createdAt: Date; expiresAt: Date }) => expiresAt.getTime() - createdAt.getTime() > 7 * 86_400_000 + 1000;
const deliveryOf = (status: string | null) => status === 'provider_accepted' ? 'sent' : status === 'cancelled' ? 'link'
  : status && ['pending', 'processing', 'retry', 'queued'].includes(status) ? 'waiting' : 'failed';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const invitations = await db.select({
      ...invitationFields,
      canReplace: canReplace(actor),
      emailStatus: deliveryJobs.status,
    }).from(companyInvitations)
      .leftJoin(deliveryJobs, and(eq(deliveryJobs.companyId, actor.companyId), eq(deliveryJobs.eventKey, sql`'invitation:' || ${companyInvitations.id}`)))
      .where(invitationScope(actor)).orderBy(desc(companyInvitations.createdAt));
    return jsonOk(invitations.map(({ emailStatus, ...invitation }) => ({ ...invitation, delivery: madeLink(invitation) ? 'link' : deliveryOf(emailStatus) })));
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const body = await readJson<{ action?: 'create' | 'look' | 'accept' | 'replace' | 'link' | 'cancel'; invitationId?: string; token?: string; proof?: string; email?: string; role?: 'admin' | 'manager' | 'member'; managerId?: string | null; teamId?: string | null }>(request);
    if (body.action === 'look') {
      // Fills in the page behind the link: only for somebody who holds the whole link, never from the token alone.
      const { token, proof } = body;
      if (typeof token !== 'string' || typeof proof !== 'string') return jsonError('This invitation link is not complete. Open it again from the email.', 400);
      const [found] = await getDatabase().db.select({ email: companyInvitations.email, company: companies.name }).from(companyInvitations)
        .innerJoin(companies, eq(companies.id, companyInvitations.companyId))
        .innerJoin(authVerification, and(eq(authVerification.id, sql`'tempo-invite:' || ${companyInvitations.id}`), eq(authVerification.identifier, 'tempo-invite:' + hashToken(proof))))
        .where(and(eq(companyInvitations.tokenHash, hashToken(token)), eq(companyInvitations.status, 'pending'), gt(companyInvitations.expiresAt, new Date()))).limit(1);
      return found ? jsonOk(found) : jsonError('This invitation was already used, cancelled or has expired. Ask the person who invited you for a new one.', 410);
    }
    if (body.action === 'accept') {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session || !body.token) return jsonError('Sign in and invitation token are required.', 401);
      const { db } = getDatabase();
      const invitationHash = hashToken(body.token);
      return db.transaction(async (tx) => {
        const [invitation] = await tx.select().from(companyInvitations).where(and(
          eq(companyInvitations.tokenHash, invitationHash), eq(companyInvitations.status, 'pending'),
        )).for('update').limit(1);
        if (!invitation || invitation.expiresAt < new Date()) return jsonError('This invitation was already used, cancelled or has expired. Ask the person who invited you for a new one.', 410);
        if (invitation.email.toLowerCase() !== session.user.email.toLowerCase()) return jsonError('This invitation is for another email address than the one you are signed in with.', 403);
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
    if (body.action === 'link' || body.action === 'cancel') return changeInvitation(db, actor, body.action, body.invitationId);
    const replacing = body.action === 'replace';
    const replacementId = replacing && typeof body.invitationId === 'string' ? body.invitationId : '';
    if (replacing && !replacementId) return jsonError('Invitation id is required.');
    if (!replacing && !body.email?.includes('@')) return jsonError('Enter a valid email address.');
    if (!replacing && actor.role === 'manager' && body.role && body.role !== 'member') return jsonError('As a manager you can only invite members.', 403);
    const managerSubmission = !replacing && actor.role === 'manager';
    const acknowledged = () => jsonOk({ message: 'Invitation request received.', emailReady: mailConfigured() }, 202);
    return db.transaction(async (tx) => {
      if (!await canAdmitInvitation(tx, actor.companyId)) {
        return jsonError('Too many invitations. Try again in a minute.', 429);
      }
      let previous: typeof companyInvitations.$inferSelect | undefined;
      if (replacementId) {
        [previous] = await tx.select().from(companyInvitations)
          .where(and(eq(companyInvitations.id, replacementId), invitationScope(actor))).for('update');
        if (!previous) return jsonError('This invitation no longer exists.', 404);
        const [revoked] = await tx.update(companyInvitations).set({ status: 'revoked' })
          .where(and(eq(companyInvitations.id, previous.id), canReplace(actor))).returning({ id: companyInvitations.id });
        if (!revoked) return jsonError('This invitation was already used or cancelled.', 409);
        await endLink(tx, [previous.id]);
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
        if (!manager) return jsonError('Something chosen here no longer exists. Load the page again.');
        if (teamId !== null) {
          const [team] = await tx.select({ id: teams.id }).from(teams)
            .where(and(eq(teams.companyId, actor.companyId), eq(teams.id, teamId))).for('key share');
          if (!team) return jsonError('Something chosen here no longer exists. Load the page again.');
        }
      }
      // One that ran out never stands in the way of a new one.
      const ended = await tx.update(companyInvitations).set({ status: 'revoked' }).where(and(
        eq(companyInvitations.companyId, actor.companyId), sql`lower(${companyInvitations.email}) = ${email.toLowerCase()}`,
        eq(companyInvitations.status, 'pending'), lte(companyInvitations.expiresAt, new Date()),
      )).returning({ id: companyInvitations.id });
      await endLink(tx, ended.map(({ id }) => id));
      const [already] = await tx.select({ active: members.active }).from(members).innerJoin(authUser, eq(authUser.id, members.userId))
        .where(and(eq(members.companyId, actor.companyId), sql`lower(${authUser.email}) = ${email.toLowerCase()}`)).limit(1);
      if (already) {
        if (managerSubmission) return acknowledged();
        return jsonError(already.active ? 'This person is already in your company.' : 'This person was here before. Turn them on again under People instead.', 409);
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
      await queueMail(tx, { companyId: actor.companyId, kind: 'invitation', eventKey: `invitation:${created.id}`, payload: { to: created.email, subject: 'You have been invited to Neander Time Tracking', text: 'You have been invited to join a Neander Time Tracking workspace. The invitation expires in 7 days.', link: `${appOrigin()}${acceptPath}#proof=${proof}`, invitationId: created.id } });
      await audit(tx, actor.companyId, actor.memberId, previous ? 'invitation_sent_again' : 'invitation_created', `invitation:${created.id}`, { email, role });
      return managerSubmission ? acknowledged() : jsonOk({ invitation: created, token, acceptPath, emailReady: mailConfigured() }, 201);
    }).catch((error: unknown) => {
      const databaseError = routeDatabaseError(error);
      if (databaseError?.sqlState !== '23505' || databaseError.constraint !== 'company_invitations_company_email_pending') throw error;
      const errorId = logRouteFailure(databaseError.sqlState);
      if (managerSubmission) return acknowledged();
      const response = jsonError('This person already has an open invitation.', 409);
      response.headers.set('x-error-id', errorId);
      return response;
    });
  });
}

async function changeInvitation(db: ReturnType<typeof getDatabase>['db'], actor: Actor, action: 'link' | 'cancel', invitationId?: string) {
  if (typeof invitationId !== 'string' || !invitationId) return jsonError('Invitation id is required.');
  return db.transaction(async (tx) => {
    const [invitation] = await tx.select({ id: companyInvitations.id, email: companyInvitations.email }).from(companyInvitations)
      .where(and(eq(companyInvitations.id, invitationId), invitationScope(actor))).for('update');
    if (!invitation) return jsonError('This invitation no longer exists.', 404);
    const token = randomBytes(32).toString('base64url'), proof = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 86_400_000);
    const [changed] = await tx.update(companyInvitations)
      .set(action === 'cancel' ? { status: 'revoked' } : { tokenHash: hashToken(token), expiresAt })
      .where(and(eq(companyInvitations.id, invitation.id), canReplace(actor))).returning({ id: companyInvitations.id });
    if (!changed) return jsonError('This invitation was already used or cancelled.', 409);
    await endLink(tx, [invitation.id]);
    await audit(tx, actor.companyId, actor.memberId, action === 'cancel' ? 'invitation_cancelled' : 'invitation_link_made', `invitation:${invitation.id}`, { email: invitation.email });
    if (action === 'cancel') return jsonOk({ id: invitation.id, status: 'revoked' });
    // Only this answer ever holds the link. The database keeps fingerprints of it, and every earlier link stops here.
    await tx.insert(authVerification).values({ id: proofId(invitation.id), identifier: 'tempo-invite:' + hashToken(proof), value: invitation.id, expiresAt });
    const response = jsonOk({ link: `${appOrigin()}/invite/${token}#proof=${proof}`, expiresAt });
    response.headers.set('cache-control', 'no-store');
    return response;
  });
}
