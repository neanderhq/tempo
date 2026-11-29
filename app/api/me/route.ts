import { authUser, companies, members } from '../../db/schema';
import { auth } from '../../lib/auth';
import { eq } from 'drizzle-orm';
import { assertSameOrigin, jsonError, jsonOk, readJson, requireActor, runRoute } from '../../lib/api';
import { audit } from '../../lib/timesheet';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const session = await auth.api.getSession({ headers: request.headers });
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    const [membership] = await db.select().from(members).where(eq(members.id, actor.memberId)).limit(1);
    const [user] = await db.select().from(authUser).where(eq(authUser.id, actor.userId)).limit(1);
    return jsonOk({ session: session ? { id: session.session?.id ?? null, user: { ...session.user, name: user?.name ?? session.user.name } } : null, company, member: membership });
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const { db, actor } = await requireActor(request);
    const body = await readJson<{ name?: unknown }>(request);
    if (typeof body.name !== 'string') return jsonError('Your name must be between 1 and 120 characters.');
    const name = body.name.trim();
    if (name.length < 1 || name.length > 120) return jsonError('Your name must be between 1 and 120 characters.');
    return db.transaction(async (tx) => {
      const [user] = await tx.select({ name: authUser.name }).from(authUser).where(eq(authUser.id, actor.userId)).limit(1);
      if (!user) return jsonError('User not found.', 404);
      await tx.update(authUser).set({ name, updatedAt: new Date() }).where(eq(authUser.id, actor.userId));
      await audit(tx, actor.companyId, actor.memberId, 'member_name_updated', actor.memberId, { previousName: user.name, name });
      return jsonOk({ name });
    });
  });
}
