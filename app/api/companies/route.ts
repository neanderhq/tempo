import { and, eq } from 'drizzle-orm';
import { companies, members } from '../../db/schema';
import { auth } from '../../lib/auth';
import { getDatabase } from '../../db';
import { assertSameOrigin, jsonError, jsonOk, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request); const session = await auth.api.getSession({ headers: request.headers }); if (!session) return jsonError('Authentication required.', 401);
    const { db } = getDatabase();
    return jsonOk(await db.select({ company: companies, membership: members }).from(members).innerJoin(companies, eq(companies.id, members.companyId)).where(and(eq(members.userId, session.user.id), eq(members.active, true))));
  });
}
