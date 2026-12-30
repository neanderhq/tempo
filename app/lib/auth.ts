import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { verifyPassword } from 'better-auth/crypto';
import { and, eq, exists, gt, isNotNull, sql } from 'drizzle-orm';
import { getDatabase, type Database } from '../db';
import { authAccount, authSession, authUser, authVerification, auditEvents, companyInvitations, deliveryJobs, members } from '../db/schema';
import { authSecret } from './auth-secret';
import { authenticateIdentity, enrollIdentity, managedAuth, managedUser } from './identity';
import { appOrigin, queueMail } from './jobs';
import { isValidPassword, passwordMax, passwordRequirement } from './password-policy';

const sessionLifetime = 7 * 24 * 60 * 60;
const sessionCookie = 'tempo.session_token';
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
  if (!isValidPassword(value)) {
    throw new Response(passwordRequirement, { status: 400 });
  }
  return value;
}

const cookieValue = (headers: Headers) => headers.get('cookie')?.match(/(?:^|;\s*)tempo\.session_token=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
const cookieHeader = (value: string, maxAge: number) => `${sessionCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${appOrigin().startsWith('https:') ? '; Secure' : ''}`;

async function userByEmail(email: string, database: Pick<Database, 'select'> = getDatabase().db) {
  const [user] = await database.select().from(authUser).where(sql`lower(${authUser.email}) = ${email}`).limit(1);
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

async function signUpEmail({ body, headers }: { body: { name?: unknown; email?: unknown; password?: unknown }; headers?: Headers }, database: Pick<Database, 'select' | 'insert'> = getDatabase().db) {
  const email = accountAddress(body.email), password = requirePassword(body.password);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!email || !name || name.length > 120) throw new Response('Enter a valid email and a name of at most 120 characters.', { status: 400 });
  if (await userByEmail(email, database)) throw new Response('That email already has an account. Sign in to continue.', { status: 409 });
  // Deterministic, private identity scoped to this project so a failed setup can retry safely.
  const id = createHmac('sha256', authSecret()!).update('tempo:identity:').update(email).digest('hex');
  const identity = { id, email, name };
  const native = await enrollIdentity(identity, password);
  const [user] = await database.insert(authUser).values(identity).onConflictDoNothing().returning();
  if (!user) throw new Response('That email already has an account. Sign in to continue.', { status: 409 });
  return issueSession(localUser(user), native.auth_time, headers, database);
}

export async function signUpWithInvitation(body: { name?: unknown; email?: unknown; password?: unknown; token?: unknown; proof?: unknown }, headers: Headers) {
  const email = accountAddress(body.email);
  const { token, proof } = body;
  const credential = /^[A-Za-z0-9_-]{43}$/;
  const invalidInvitation = () => new Response('Use a current invitation sent to this email address.', { status: 403 });
  if (!email || typeof token !== 'string' || !credential.test(token)
      || typeof proof !== 'string' || !credential.test(proof)) throw invalidInvitation();
  const proofIdentifier = 'tempo-invite:' + digest(proof);
  return getDatabase().db.transaction(async (tx) => {
    const checkedAt = new Date();
    const mailboxProof = tx.select({ id: authVerification.id }).from(authVerification).where(and(
      eq(authVerification.id, sql`'tempo-invite:' || ${companyInvitations.id}`),
      eq(authVerification.identifier, proofIdentifier),
      gt(authVerification.expiresAt, checkedAt),
    ));
    // Check eligibility before reporting contention. The update below still claims the proof atomically.
    const [invitation] = await tx.select().from(companyInvitations).where(and(
      eq(companyInvitations.tokenHash, digest(token)), eq(companyInvitations.status, 'pending'),
      gt(companyInvitations.expiresAt, checkedAt), exists(mailboxProof),
    )).for('update', { noWait: true }).limit(1);
    const now = new Date();
    if (!invitation || invitation.expiresAt <= now || invitation.email.toLowerCase() !== email) throw invalidInvitation();
    const [claim] = await tx.update(authVerification)
      .set({ identifier: 'tempo-invite:consumed', expiresAt: now }).where(and(
      eq(authVerification.id, `tempo-invite:${invitation.id}`),
      eq(authVerification.identifier, proofIdentifier),
      gt(authVerification.expiresAt, now),
    )).returning({ id: authVerification.id });
    if (!claim) throw invalidInvitation();
    // Keep the consumed marker until acceptance so the invitation is still recognized as having issued mailbox proof.
    // Commit it together with the local account and session so failed enrollments can retry.
    return signUpEmail({ body, headers }, tx);
  });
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

export async function requestPasswordReset(value: unknown) {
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
    // Use a separate advisory lock namespace from the per-account locks.
    // Count committed admissions and enqueue under the same transaction lock.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('tempo'), hashtext('password-reset-admission'))`);
    const recent = await tx.select({ id: deliveryJobs.id }).from(deliveryJobs).where(and(
      eq(deliveryJobs.kind, 'password_reset'),
      sql`${deliveryJobs.createdAt} > statement_timestamp() - interval '1 minute'`,
      sql`${deliveryJobs.eventKey} not like '%:restored:%' and ${deliveryJobs.eventKey} not like 'reissue:%'`,
    )).limit(resetAggregateLimit);
    if (recent.length >= resetAggregateLimit) return;
    const token = randomBytes(32).toString('base64url');
    const tokenHash = digest(token);
    await tx.insert(authVerification).values({ id: randomUUID(), identifier: 'tempo-reset:' + tokenHash, value: user.id, expiresAt: new Date(Date.now() + 3_600_000) });
    const memberships = await tx.select({ companyId: members.companyId }).from(members).where(eq(members.userId, user.id));
    for (const membership of memberships) {
      await tx.insert(auditEvents).values({ companyId: membership.companyId, actorId: null, action: 'password_reset_requested', subject: user.id, details: { email: user.email } });
    }
    await queueMail(tx, {
      companyId: memberships[0]?.companyId ?? null, kind: 'password_reset', eventKey: `password_reset:${user.id}:${tokenHash}`,
      payload: { to: user.email, subject: 'Reset your Neander Time Tracking password', text: 'If you did not request a password reset, you can ignore this email.', link: `${appOrigin()}/api/auth/reset-password/${token}` },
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
    throw new Response('Neander Time Tracking could not confirm the password update. Request a new reset link.', { status: 503 });
  }
  await db.delete(authSession).where(eq(authSession.userId, user.id));
  return { status: true };
}

/** Somebody signed in chooses a new password. The one they use now must be right. Every other device is signed out, this one gets a fresh session. */
export async function changePassword(body: { password?: unknown; newPassword?: unknown }, headers: Headers) {
  const current = await getSession({ headers });
  if (!current) throw new Response('Authentication required', { status: 401 });
  if (typeof body.password !== 'string' || !body.password) throw new Response('Enter the password you use now.', { status: 400 });
  const password = requirePassword(body.newPassword);
  if (password === body.password) throw new Response('Choose a password that is different from the one you use now.', { status: 400 });
  const { db } = getDatabase();
  const [row] = await db.select().from(authUser).where(eq(authUser.id, current.user.id)).limit(1);
  if (!row) throw new Response('Authentication required', { status: 401 });
  const user = localUser(row), identity = { ...user, email: user.email.toLowerCase() };
  if (body.password.length > passwordMax || !await authenticateIdentity(identity, body.password)) throw new Response('This is not the password you use now.', { status: 400 });
  await managedAuth().updateUser(user.id, { password });
  await managedAuth().revokeRefreshTokens(user.id);
  const native = await authenticateIdentity(identity, password);
  if (!native) throw new Response('Your new password is saved. Please sign in with it.', { status: 503 });
  await db.delete(authSession).where(eq(authSession.userId, user.id));
  const memberships = await db.select({ companyId: members.companyId, id: members.id }).from(members).where(and(eq(members.userId, user.id), eq(members.active, true)));
  for (const member of memberships) await db.insert(auditEvents).values({ companyId: member.companyId, actorId: member.id, action: 'password_changed', subject: member.id, details: {} });
  return issueSession(user, native.auth_time, headers);
}

export const auth = { api: { getSession, signUpEmail, signInEmail, resetPassword } };
