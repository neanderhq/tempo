import { eq } from 'drizzle-orm';
import { auth } from '../../lib/auth';
import { jsonOk, runRoute } from '../../lib/api';
import { getDatabase } from '../../db';
import { companies, members } from '../../db/schema';

export async function GET(request: Request) {
  return runRoute(async () => {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return new Response('Authentication required', { status: 401 });
    const { db } = getDatabase();
    const [row] = await db.select({ member: members, company: companies }).from(members).innerJoin(companies, eq(companies.id, members.companyId)).where(eq(members.userId, session.user.id)).limit(1);
    if (!row || !row.member.active) return new Response('Active company membership required', { status: 403 });
    return jsonOk({ session: { id: session.session.id, user: session.user }, ...row });
  });
}
