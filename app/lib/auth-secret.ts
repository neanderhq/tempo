// Keep the generated project key stable across upgrades; it protects queued messages and enrollment IDs.
// Development and tests supply their own explicit value (.env.local, the test runner).
export function authSecret(env: Record<string, string | undefined> = process.env) {
  const secret = env.BETTER_AUTH_SECRET?.trim();
  if (secret) return secret;
  // `next build` loads route modules without runtime secrets; the running server is checked at startup.
  if (env.NODE_ENV === 'production' && env.NEXT_PHASE !== 'phase-production-build') {
    throw new Error('BETTER_AUTH_SECRET is required in production.');
  }
  return undefined;
}

// Next.js logs an instrumentation error but keeps serving, so the server process exits itself instead.
export function requireAuthSecretAtStartup(env: Record<string, string | undefined> = process.env, exit: (code: number) => void = process.exit) {
  try {
    authSecret(env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    exit(1);
  }
}
