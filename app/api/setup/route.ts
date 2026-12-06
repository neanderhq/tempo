import { timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { auth } from '../../lib/auth';
import { assertSameOrigin, jsonError, readJson, runRoute } from '../../lib/api';
import { getDatabase } from '../../db';
import { companies, members } from '../../db/schema';

type Account = { name?: unknown; email?: unknown; password?: unknown };
type SetupBody = { name?: string; timezone?: string; weekStart?: number; setupKey?: string; account?: Account };

export async function POST(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const expectedKey = process.env.COMPANY_SETUP_KEY;
    if (!expectedKey) return jsonError('Company setup is disabled until COMPANY_SETUP_KEY is configured.', 503);
    const body = await readJson<SetupBody>(request, 4096);
    const key = typeof body.setupKey === 'string' ? body.setupKey : request.headers.get('x-company-setup-key');
    const provided = Buffer.from(key ?? '');
    const expected = Buffer.from(expectedKey);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return jsonError('Invalid company setup key.', 403);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const timezone = typeof body.timezone === 'string' ? body.timezone.trim() : '';
    const weekStart = body.weekStart ?? 1;
    if (!name || name.length > 120 || !timezone || !Number.isInteger(weekStart) || weekStart < 0 || weekStart > 6) return jsonError('Company name, IANA timezone, and week start are required.');
    try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(); } catch { return jsonError('Timezone must be a valid IANA timezone.'); }

    const { db } = getDatabase();
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(684921037)`);
      const [existing] = await tx.select({ id: companies.id }).from(companies).limit(1);
      if (existing) return null;

      let session = await auth.api.getSession({ headers: request.headers });
      let headers: Headers | undefined;
      if (body.account) {
        let signed;
        try { signed = await auth.api.signUpEmail({ body: body.account, headers: request.headers }); }
        catch (error) {
          if (!(error instanceof Response) || error.status !== 409) throw error;
          // If account creation succeeded during an interrupted setup, prove the same credentials.
          signed = await auth.api.signInEmail({ body: body.account, headers: request.headers });
        }
        session = { user: signed.response.user, session: { id: '' } };
        headers = signed.headers;
      }
      if (!session) throw new Response('Authentication required.', { status: 401 });
      const [company] = await tx.insert(companies).values({ name, timezone, weekStart }).returning();
      const [member] = await tx.insert(members).values({ companyId: company.id, userId: session.user.id, role: 'admin', timezone }).returning({ id: members.id, companyId: members.companyId, role: members.role });
      return { company, member, headers };
    });
    if (!result) return jsonError('Tempo is already set up.', 409);
    const { company, member, headers } = result;
    return Response.json({ company, member }, { status: 201, headers });
  });
}
