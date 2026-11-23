import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { getDatabase } from '../db';
import { authUser, authSession, authAccount, authVerification, auditEvents, members } from '../db/schema';
import { eq } from 'drizzle-orm';
import { sendTempoEmail } from './email';
import { authSecret } from './auth-secret';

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
    requireEmailVerification: false,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      if (process.env.DATABASE_URL) {
        const { db } = getDatabase();
        const memberships = await db.select({ companyId: members.companyId }).from(members).where(eq(members.userId, user.id));
        for (const membership of memberships) await db.insert(auditEvents).values({ companyId: membership.companyId, actorId: null, action: 'password_reset_requested', subject: user.id, details: { email: user.email } });
      }
      if (user.email.toLowerCase().endsWith('.test')) return;
      await sendTempoEmail({ to: user.email, subject: 'Reset your Tempo password', html: `<p>We received a request to reset your Tempo password.</p><p><a href="${url}">Choose a new password</a></p><p>If you did not request this, you can ignore this email.</p>` });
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
