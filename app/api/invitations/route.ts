import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { auth } from '../../lib/auth';
import { getDatabase } from '../../db';
import { appOrigin, queueMail } from '../../lib/jobs';
import { authVerification, companyInvitations, members } from '../../db/schema';
import { assertSameOrigin, jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

function hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const invitations = await db.select({
      id: companyInvitations.id,
      email: companyInvitations.email,
      role: companyInvitations.role,
      managerId: companyInvitations.managerId,
      teamId: companyInvitations.teamId,
      status: companyInvitations.status,
      expiresAt: companyInvitations.expiresAt,
      acceptedAt: companyInvitations.acceptedAt,
      createdAt: companyInvitations.createdAt,
    }).from(companyInvitations).where(and(
      eq(companyInvitations.companyId, actor.companyId),
      actor.role === 'manager' ? eq(companyInvitations.managerId, actor.memberId) : undefined,
    ));
    return jsonOk(invitations);
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const body = await readJson<{ action?: 'create' | 'accept'; token?: string; email?: string; role?: 'admin' | 'manager' | 'member'; managerId?: string | null; teamId?: string | null }>(request);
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
    if (!body.email?.includes('@')) return jsonError('A valid invitation email is required.');
    if (actor.role === 'manager' && body.role && body.role !== 'member') return jsonError('Managers may only invite members.', 403);
    const email = body.email.trim().toLowerCase();
    const token = randomBytes(32).toString('base64url');
    const proof = randomBytes(32).toString('base64url');
    const acceptPath = `/invite/${token}`;
    const invitation = await db.transaction(async (tx) => {
      const [created] = await tx.insert(companyInvitations).values({ companyId: actor.companyId, email, role: body.role ?? 'member', managerId: body.managerId ?? (actor.role === 'manager' ? actor.memberId : null), teamId: body.teamId ?? null, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 7 * 86_400_000) }).returning({
        id: companyInvitations.id,
        email: companyInvitations.email,
        role: companyInvitations.role,
        managerId: companyInvitations.managerId,
        teamId: companyInvitations.teamId,
        status: companyInvitations.status,
        expiresAt: companyInvitations.expiresAt,
        acceptedAt: companyInvitations.acceptedAt,
        createdAt: companyInvitations.createdAt,
      });
      await tx.insert(authVerification).values({
        id: `tempo-invite:${created.id}`, identifier: 'tempo-invite:' + hashToken(proof),
        value: created.id, expiresAt: created.expiresAt,
      });
      await queueMail(tx, { companyId: actor.companyId, kind: 'invitation', eventKey: `invitation:${created.id}`, payload: { to: created.email, subject: 'You have been invited to Tempo', text: 'You have been invited to join a Tempo workspace. The invitation expires in 7 days.', link: `${appOrigin()}${acceptPath}#proof=${proof}`, invitationId: created.id } });
      return created;
    });
    return jsonOk({ invitation, token, acceptPath }, 201);
  });
}
