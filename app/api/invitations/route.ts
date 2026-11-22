import { createHash, randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { auth } from '../../lib/auth';
import { getDatabase } from '../../db';
import { enqueueJob } from '../../lib/jobs';
import { companyInvitations, members } from '../../db/schema';
import { assertSameOrigin, jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

function hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    return jsonOk(await db.select().from(companyInvitations).where(eq(companyInvitations.companyId, actor.companyId)));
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
      const [invitation] = await db.select().from(companyInvitations).where(and(eq(companyInvitations.tokenHash, invitationHash), eq(companyInvitations.status, 'pending'))).limit(1);
      if (!invitation || invitation.expiresAt < new Date()) return jsonError('Invitation is invalid or expired.', 410);
      if (invitation.email.toLowerCase() !== session.user.email.toLowerCase()) return jsonError('This invitation was issued to a different email address.', 403);
      const [member] = await db.insert(members).values({ companyId: invitation.companyId, userId: session.user.id, role: invitation.role, managerId: invitation.managerId, teamId: invitation.teamId, invitedAt: new Date() }).onConflictDoNothing().returning();
      await db.update(companyInvitations).set({ status: 'accepted', acceptedAt: new Date() }).where(eq(companyInvitations.id, invitation.id));
      return jsonOk({ member }, 201);
    }
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    if (!body.email?.includes('@')) return jsonError('A valid invitation email is required.');
    if (actor.role === 'manager' && body.role && body.role !== 'member') return jsonError('Managers may only invite members.', 403);
    const token = randomBytes(32).toString('base64url');
    const [invitation] = await db.insert(companyInvitations).values({ companyId: actor.companyId, email: body.email.trim().toLowerCase(), role: body.role ?? 'member', managerId: body.managerId ?? (actor.role === 'manager' ? actor.memberId : null), teamId: body.teamId ?? null, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 7 * 86_400_000) }).returning();
    const acceptPath = `/invite/${token}`;
    await enqueueJob(db, { companyId: actor.companyId, kind: 'email.invitation', dedupeKey: `invitation:${invitation.id}`, payload: { to: invitation.email, template: 'invitation', subject: 'You have been invited to Tempo', html: `<p>You have been invited to join a Tempo workspace.</p><p><a href="${process.env.APP_ORIGIN ?? ''}${acceptPath}">Accept your invitation</a></p>` } });
    return jsonOk({ invitation, token, acceptPath }, 201);
  });
}
