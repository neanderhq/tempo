import { auth } from '../../lib/auth';
import { assertSameOrigin, jsonError, jsonOk, readJson, runRoute } from '../../lib/api';
import { getDatabase } from '../../db';
import { companies, members } from '../../db/schema';
import { sql } from 'drizzle-orm';

type SetupBody = { name?: string; timezone?: string; weekStart?: number; setupKey?: string };

export async function POST(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const expectedKey = process.env.COMPANY_SETUP_KEY;
    if (!expectedKey) return jsonError('Company setup is disabled until COMPANY_SETUP_KEY is configured.', 503);
    const body = await readJson<SetupBody>(request);
    if (body.setupKey !== expectedKey && request.headers.get('x-company-setup-key') !== expectedKey) return jsonError('Invalid company setup key.', 403);
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return jsonError('Authentication required.', 401);
    const name = body.name?.trim();
    const timezone = body.timezone?.trim();
    const weekStart = body.weekStart ?? 1;
    if (!name || name.length > 120 || !timezone || !Number.isInteger(weekStart) || weekStart < 0 || weekStart > 6) return jsonError('Company name, IANA timezone, and week start are required.');
    try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(); } catch { return jsonError('Timezone must be a valid IANA timezone.'); }
    const { db } = getDatabase();
    const result = await db.transaction(async (tx) => {
      // Serialize first-run requests so concurrent calls cannot create two companies.
      await tx.execute(sql`select pg_advisory_xact_lock(684921037)`);
      const [existing] = await tx.select({ id: companies.id }).from(companies).limit(1);
      if (existing) return null;
      const [company] = await tx.insert(companies).values({ name, timezone, weekStart }).returning();
      const [member] = await tx.insert(members).values({ companyId: company.id, userId: session.user.id, role: 'admin', timezone }).returning({ id: members.id, companyId: members.companyId, role: members.role });
      return { company, member };
    });
    if (!result) return jsonError('Tempo is already set up.', 409);
    return jsonOk(result, 201);
  });
}
