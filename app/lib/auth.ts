import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { getDatabase } from '../db';
import { authUser, authSession, authAccount, authVerification, auditEvents, members } from '../db/schema';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { authSecret } from './auth-secret';
import { queueMail } from './jobs';

const memoryDatabase = { user: [], session: [], account: [], verification: [] };
const database = process.env.DATABASE_URL
  ? drizzleAdapter(getDatabase().db, { provider: 'pg', schema: { user: authUser, session: authSession, account: authAccount, verification: authVerification } })
  : memoryAdapter(memoryDatabase);

export const auth = betterAuth({
  secret: authSecret(),
  baseURL: process.env.BETTER_AUTH_URL ?? process.env.APP_ORIGIN ?? 'http://localhost:3000',
  database,
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    requireEmailVerification: false,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      if (!process.env.DATABASE_URL) return;
      const { db } = getDatabase();
      await db.transaction(async (tx) => {
        const memberships = await tx.select({ companyId: members.companyId }).from(members).where(eq(members.userId, user.id));
        for (const membership of memberships) await tx.insert(auditEvents).values({ companyId: membership.companyId, actorId: null, action: 'password_reset_requested', subject: user.id, details: { email: user.email } });
        // Each reset link is its own event; the key never contains the token itself.
        await queueMail(tx, { companyId: memberships[0]?.companyId ?? null, kind: 'password_reset', eventKey: `password_reset:${user.id}:${createHash('sha256').update(url).digest('hex').slice(0, 32)}`, payload: { to: user.email, subject: 'Reset your Tempo password', text: 'We received a request to reset your Tempo password. If you did not request this, you can ignore this email.', link: url } });
      });
    },
  },
  trustedOrigins: [process.env.APP_ORIGIN ?? 'http://localhost:3000', 'http://127.0.0.1:3000'],
  advanced: {
    cookiePrefix: 'tempo',
    useSecureCookies: process.env.NODE_ENV === 'production',
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 20,
  },
});
