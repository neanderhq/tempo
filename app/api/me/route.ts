import { authUser, companies, members } from '../../db/schema';
import { auth } from '../../lib/auth';
import { eq } from 'drizzle-orm';
import { companyLogo } from '../../lib/logo';
import { assertSameOrigin, jsonError, jsonOk, readJson, requireActor, runRoute } from '../../lib/api';
import { audit } from '../../lib/timesheet';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const session = await auth.api.getSession({ headers: request.headers });
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    const [membership] = await db.select().from(members).where(eq(members.id, actor.memberId)).limit(1);
    const [user] = await db.select().from(authUser).where(eq(authUser.id, actor.userId)).limit(1);
    return jsonOk({ session: session ? { id: session.session?.id ?? null, user: { ...session.user, name: user?.name ?? session.user.name } } : null, company, member: membership, logo: await companyLogo(db, actor.companyId) });
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const { db, actor } = await requireActor(request);
    const body = await readJson<{ name?: unknown; notifyDue?: unknown; notifyReturned?: unknown; notifyReview?: unknown }>(request);
    const choices = Object.fromEntries((['notifyDue', 'notifyReturned', 'notifyReview'] as const).filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
    if (Object.keys(choices).length) {
      if (Object.values(choices).some((value) => typeof value !== 'boolean')) return jsonError('Switch the email on or off.');
      const [member] = await db.update(members).set(choices).where(eq(members.id, actor.memberId)).returning({ notifyDue: members.notifyDue, notifyReturned: members.notifyReturned, notifyReview: members.notifyReview });
      return jsonOk(member);
    }
    if (typeof body.name !== 'string') return jsonError('Your name must be between 1 and 120 characters.');
    const name = body.name.trim();
    if (name.length < 1 || name.length > 120) return jsonError('Your name must be between 1 and 120 characters.');
    return db.transaction(async (tx) => {
      const [user] = await tx.select({ name: authUser.name }).from(authUser).where(eq(authUser.id, actor.userId)).limit(1);
      if (!user) return jsonError('This person no longer exists.', 404);
      await tx.update(authUser).set({ name, updatedAt: new Date() }).where(eq(authUser.id, actor.userId));
      await audit(tx, actor.companyId, actor.memberId, 'member_name_updated', actor.memberId, { previousName: user.name, name });
      return jsonOk({ name });
    });
  });
}
