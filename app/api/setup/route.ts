import { sql } from 'drizzle-orm';
import { accountAddress, issueSession, localUser, requirePassword } from '../../lib/auth';
import { assertSameOrigin, jsonError, readJson, runRoute } from '../../lib/api';
import { setupIsOpen } from '../../lib/first-company';
import { completePublisherClaim, sendPublisherLink, verifyPublisherClaim } from '../../lib/publisher';
import { appOrigin } from '../../lib/jobs';
import { getDatabase } from '../../db';
import { authUser, companies, members } from '../../db/schema';

type Account = { name?: unknown; email?: unknown; password?: unknown };
type SetupBody = { action?: string; email?: unknown; name?: string; timezone?: string; weekStart?: number; code?: unknown; account?: Account };
const setupComplete = () => jsonError('Neander Time Tracking is already set up.', 409);

export async function POST(request: Request) {
  return runRoute(async () => {
    assertSameOrigin(request);
    const body = await readJson<SetupBody>(request, 4096);
    const { db } = getDatabase();
    if (body.action === 'send-link') {
      const email = accountAddress(body.email);
      if (!email) return jsonError('Enter a valid email address.');
      if (!(await setupIsOpen(db))) return setupComplete();
      await sendPublisherLink(email, appOrigin());
      return Response.json({ sent: true }, { headers: { 'cache-control': 'no-store' } });
    }
    const email = accountAddress(body.account?.email);
    const accountName = typeof body.account?.name === 'string' ? body.account.name.trim() : '';
    if (!email || !accountName || accountName.length > 120) return jsonError('Enter a valid email and a name of at most 120 characters.');
    const code = body.code;
    if (typeof code !== 'string' || !code || code.length > 2048) return jsonError('Open the sign-in link sent to your email.');
    const password = requirePassword(body.account?.password);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const timezone = typeof body.timezone === 'string' ? body.timezone.trim() : '';
    const weekStart = body.weekStart ?? 1;
    if (!name || name.length > 120 || !timezone || !Number.isInteger(weekStart) || weekStart < 0 || weekStart > 6) return jsonError('Company name, IANA timezone, and week start are required.');
    try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(); } catch { return jsonError('Timezone must be a valid IANA timezone.'); }

    if (!(await setupIsOpen(db))) return setupComplete();
    const verified = await verifyPublisherClaim(email, code);
    return db.transaction(async (tx) => {
      const { rows: [lock] } = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(684921037) as locked`);
      if (!lock.locked) return jsonError('Neander Time Tracking setup is in progress. If it does not finish, request a new sign-in link.', 409);
      if (!(await setupIsOpen(tx))) return setupComplete();
      const proof = await completePublisherClaim(verified, accountName, password);
      const [user] = await tx.insert(authUser).values(proof.user).onConflictDoUpdate({
        target: authUser.id, set: { emailVerified: true }, setWhere: sql`lower(${authUser.email}) = ${email}`,
      }).returning();
      if (!user) return jsonError('This sign-in could not be linked safely. Contact your administrator.', 409);
      const [company] = await tx.insert(companies).values({ name, timezone, weekStart }).returning();
      const [member] = await tx.insert(members).values({ companyId: company.id, userId: user.id, role: 'admin', timezone }).returning({ id: members.id, companyId: members.companyId, role: members.role });
      const signedIn = await issueSession(localUser(user), proof.authenticatedAt, request.headers, tx);
      return Response.json({ company, member }, { status: 201, headers: signedIn.headers });
    });
  });
}
