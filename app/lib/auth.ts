import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { verifyPassword } from 'better-auth/crypto';
import { and, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { getDatabase, type Database } from '../db';
import { authAccount, authSession, authUser, authVerification, auditEvents, companyInvitations, deliveryJobs, members } from '../db/schema';
import { authSecret } from './auth-secret';
import { authenticateIdentity, enrollIdentity, managedAuth, managedUser } from './identity';
import { appOrigin, queueMail } from './jobs';

const sessionLifetime = 7 * 24 * 60 * 60;
const sessionCookie = 'tempo.session_token';
const passwordMin = 12;
const passwordMax = 128;
const resetSourceLimit = 3;
// Leave room in the minute worker's normal 20-job batch for other mail.
const resetAggregateLimit = 10;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const invalidCredentials = () => new Response('That email and password do not match an account.', { status: 401 });
const invalidReset = () => new Response('This password reset link is invalid, expired, or already used.', { status: 400 });
export const localUser = (user: typeof authUser.$inferSelect) => ({ id: user.id, name: user.name, email: user.email, emailVerified: user.emailVerified });
type User = ReturnType<typeof localUser>;

export function accountAddress(value: unknown) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function requirePassword(value: unknown) {
  if (typeof value !== 'string' || value.length < passwordMin || value.length > passwordMax) {
    throw new Response('Choose a password with 12 to 128 characters.', { status: 400 });
  }
  return value;
}

const cookieValue = (headers: Headers) => headers.get('cookie')?.match(/(?:^|;\s*)tempo\.session_token=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
const cookieHeader = (value: string, maxAge: number) => `${sessionCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${appOrigin().startsWith('https:') ? '; Secure' : ''}`;

async function userByEmail(email: string) {
  const [user] = await getDatabase().db.select().from(authUser).where(sql`lower(${authUser.email}) = ${email}`).limit(1);
  return user ? localUser(user) : null;
}

export async function issueSession(user: User, authenticatedAt: number, headers?: Headers, database: Pick<Database, 'insert'> = getDatabase().db) {
  const value = randomBytes(32).toString('base64url');
  await database.insert(authSession).values({
    id: randomUUID(), token: digest(value), userId: user.id, createdAt: new Date(authenticatedAt * 1000),
    expiresAt: new Date(Date.now() + sessionLifetime * 1000), userAgent: headers?.get('user-agent') ?? null,
  });
  return { response: { user }, headers: new Headers({ 'set-cookie': cookieHeader(value, sessionLifetime) }) };
}

async function getSession({ headers }: { headers: Headers }) {
  const value = cookieValue(headers);
  if (!value) return null;
  const { db } = getDatabase();
  const [row] = await db.select({ session: authSession, user: authUser }).from(authSession)
    .innerJoin(authUser, eq(authUser.id, authSession.userId))
    .where(and(eq(authSession.token, digest(value)), gt(authSession.expiresAt, new Date()))).limit(1);
  if (!row) return null;
  const native = await managedUser(row.user.id);
  const revokedAt = Date.parse(native?.tokensValidAfterTime ?? '');
  if (!native || native.disabled || native.email?.toLowerCase() !== row.user.email.toLowerCase()
      || revokedAt > +row.session.createdAt) return null;
  return { session: { id: row.session.id }, user: localUser(row.user) };
}

async function signUpEmail({ body, headers }: { body: { name?: unknown; email?: unknown; password?: unknown }; headers?: Headers }) {
  const email = accountAddress(body.email), password = requirePassword(body.password);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!email || !name || name.length > 120) throw new Response('Enter a valid email and a name of at most 120 characters.', { status: 400 });
  if (await userByEmail(email)) throw new Response('That email already has an account. Sign in to continue.', { status: 409 });
  // Deterministic, private identity scoped to this project so a failed setup can retry safely.
  const id = createHmac('sha256', authSecret()!).update('tempo:identity:').update(email).digest('hex');
  const identity = { id, email, name };
  const native = await enrollIdentity(identity, password);
  const [user] = await getDatabase().db.insert(authUser).values(identity).onConflictDoNothing().returning();
  if (!user) throw new Response('That email already has an account. Sign in to continue.', { status: 409 });
  return issueSession(localUser(user), native.auth_time, headers);
}

export async function signUpWithInvitation(body: { name?: unknown; email?: unknown; password?: unknown; token?: unknown }, headers: Headers) {
  const email = accountAddress(body.email);
  if (!email || typeof body.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.token)) {
    throw new Response('Use a current invitation sent to this email address.', { status: 403 });
  }
  const [invitation] = await getDatabase().db.select({ email: companyInvitations.email }).from(companyInvitations).where(and(
    eq(companyInvitations.tokenHash, digest(body.token)), eq(companyInvitations.status, 'pending'),
    gt(companyInvitations.expiresAt, new Date()),
  )).limit(1);
  if (invitation?.email.toLowerCase() !== email) throw new Response('Use a current invitation sent to this email address.', { status: 403 });
  return signUpEmail({ body, headers });
}

async function clearLegacyPassword(userId: string) {
  await getDatabase().db.update(authAccount).set({ password: null })
    .where(and(eq(authAccount.userId, userId), eq(authAccount.providerId, 'credential'), isNotNull(authAccount.password)));
}

async function signInEmail({ body, headers }: { body: { email?: unknown; password?: unknown }; headers?: Headers }) {
  const email = accountAddress(body.email), password = body.password;
  if (!email || typeof password !== 'string' || !password.length || password.length > passwordMax) throw invalidCredentials();
  const user = await userByEmail(email);
  if (!user) throw invalidCredentials();
  let native = await authenticateIdentity(user, password);
  if (!native && !await managedUser(user.id)) {
    // This is a one-time upgrade. A local hash never authenticates an application session.
    const [legacy] = await getDatabase().db.select({ password: authAccount.password }).from(authAccount)
      .where(and(eq(authAccount.userId, user.id), eq(authAccount.providerId, 'credential'))).limit(1);
    if (legacy?.password && await verifyPassword({ hash: legacy.password, password })) {
      native = await enrollIdentity(user, password);
    }
  }
  if (!native) throw invalidCredentials();
  await clearLegacyPassword(user.id);
  return issueSession(user, native.auth_time, headers);
}

export async function signOut(headers: Headers) {
  const value = cookieValue(headers);
  if (value) await getDatabase().db.delete(authSession).where(eq(authSession.token, digest(value)));
  return new Headers({ 'set-cookie': cookieHeader('', 0) });
}

function resetSourceSuffix(headers: Headers) {
  // Use the peer appended by ingress. Missing or invalid peers share one budget.
  const forwarded = headers.get('x-forwarded-for') ?? '';
  const peer = forwarded.slice(forwarded.lastIndexOf(',') + 1).trim();
  const version = isIP(peer);
  const source = version === 6 && !peer.includes('%') ? new URL(`http://[${peer}]`).hostname
    : version === 4 ? peer : 'unknown';
  return ':source:' + createHmac('sha256', authSecret()!).update('tempo:reset-source:').update(source).digest('hex');
}

export async function requestPasswordReset(value: unknown, headers: Headers) {
  const email = accountAddress(value);
  const user = email ? await userByEmail(email) : null;
  if (!user) return;
  const { db } = getDatabase();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'tempo-password-reset:' + user.id}))`);
    const existing = await tx.select({ id: authVerification.id }).from(authVerification)
      .where(and(eq(authVerification.value, user.id), sql`${authVerification.identifier} like 'tempo-reset:%'`,
        sql`${authVerification.createdAt} > now() - interval '1 minute'`)).limit(1);
    if (existing.length) return;
    const sourceSuffix = resetSourceSuffix(headers);
    // Serialize admission across accounts and instances. The delivery row records the
    // admission even if the account uses its link before the window ends.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('tempo-password-reset-admission'))`);
    const [recent] = await tx.select({
      aggregate: sql<number>`count(*)::int`,
      source: sql<number>`count(*) filter (where right(${deliveryJobs.eventKey}, length(${sourceSuffix}::text)) = ${sourceSuffix})::int`,
    }).from(deliveryJobs).where(and(eq(deliveryJobs.kind, 'password_reset'),
      sql`${deliveryJobs.createdAt} > now() - interval '1 minute'`,
      sql`${deliveryJobs.eventKey} not like '%:restored:%'`));
    if (recent.source >= resetSourceLimit || recent.aggregate >= resetAggregateLimit) return;
    const token = randomBytes(32).toString('base64url');
    const tokenHash = digest(token);
    await tx.insert(authVerification).values({ id: randomUUID(), identifier: 'tempo-reset:' + tokenHash, value: user.id, expiresAt: new Date(Date.now() + 3_600_000) });
    const memberships = await tx.select({ companyId: members.companyId }).from(members).where(eq(members.userId, user.id));
    for (const membership of memberships) {
      await tx.insert(auditEvents).values({ companyId: membership.companyId, actorId: null, action: 'password_reset_requested', subject: user.id, details: { email: user.email } });
    }
    await queueMail(tx, {
      companyId: memberships[0]?.companyId ?? null, kind: 'password_reset', eventKey: `password_reset:${user.id}:${tokenHash}${sourceSuffix}`,
      payload: { to: user.email, subject: 'Reset your Tempo password', text: 'If you did not request a password reset, you can ignore this email.', link: `${appOrigin()}/api/auth/reset-password/${token}` },
    });
  });
}

function matchesReset(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw invalidReset();
  return sql`(${authVerification.identifier} = ${'tempo-reset:' + digest(value)} OR ${authVerification.identifier} = ${'reset-password:' + value})`;
}

export async function hasResetToken(token: string) {
  const { db } = getDatabase();
  try {
    const [row] = await db.select({ id: authVerification.id }).from(authVerification)
      .where(and(matchesReset(token), gt(authVerification.expiresAt, new Date()))).limit(1);
    return Boolean(row);
  } catch (error) {
    if (error instanceof Response && error.status === 400) return false;
    throw error;
  }
}

async function resetPassword({ body }: { body: { token?: unknown; newPassword?: unknown } }) {
  const password = requirePassword(body.newPassword), condition = matchesReset(body.token);
  const { db } = getDatabase();
  const [candidate] = await db.select({ userId: authVerification.value }).from(authVerification)
    .where(and(condition, gt(authVerification.expiresAt, new Date()))).limit(1);
  if (!candidate) throw invalidReset();
  // Consume pending links and revoke local sessions before contacting the provider. An unconfirmed
  // provider update must be resolved with a new link, never with a replay of the same token.
  const user = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'tempo-password-reset:' + candidate.userId}))`);
    const [claim] = await tx.delete(authVerification).where(and(condition, eq(authVerification.value, candidate.userId), gt(authVerification.expiresAt, new Date())))
      .returning({ userId: authVerification.value });
    if (!claim) throw invalidReset();
    const [row] = await tx.select().from(authUser).where(eq(authUser.id, claim.userId)).limit(1);
    if (!row) throw invalidReset();
    await tx.delete(authVerification).where(and(eq(authVerification.value, row.id),
      sql`(${authVerification.identifier} like 'tempo-reset:%' OR ${authVerification.identifier} like 'reset-password:%')`));
    await tx.delete(authSession).where(eq(authSession.userId, row.id));
    await tx.update(authAccount).set({ password: null }).where(and(eq(authAccount.userId, row.id), eq(authAccount.providerId, 'credential')));
    return localUser(row);
  });
  try {
    const native = await managedUser(user.id);
    if (native && native.email?.toLowerCase() !== user.email) throw invalidReset();
    if (native) await managedAuth().updateUser(user.id, { password });
    else await enrollIdentity(user, password);
    await managedAuth().revokeRefreshTokens(user.id);
  } catch {
    throw new Response('Tempo could not confirm the password update. Request a new reset link.', { status: 503 });
  }
  await db.delete(authSession).where(eq(authSession.userId, user.id));
  return { status: true };
}

export const auth = { api: { getSession, signUpEmail, signInEmail, resetPassword } };
