// Runs once when the Next.js server starts; a production server without its auth secret must not start.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { requireAuthSecretAtStartup } = await import('./app/lib/auth-secret');
  requireAuthSecretAtStartup();
}
