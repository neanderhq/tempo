import { companies, members } from '../../db/schema';
import { auth } from '../../lib/auth';
import { eq } from 'drizzle-orm';
import { jsonOk, requireActor, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const session = await auth.api.getSession({ headers: request.headers });
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    const [membership] = await db.select().from(members).where(eq(members.id, actor.memberId)).limit(1);
    return jsonOk({ session: session ? { id: session.session?.id ?? null, user: session.user } : null, company, member: membership });
  });
}
