export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { requireAuthSecretAtStartup } = await import('./app/lib/auth-secret');
  requireAuthSecretAtStartup();
  if (process.env.NEXT_PHASE === 'phase-production-build' || process.env.NODE_ENV !== 'production'
      || !process.env.TEMPO_JOBS_FUNCTION_ARN) return;
  const { enableManagedSchedule } = await import('./app/lib/job-schedule');
  const outcome = await enableManagedSchedule();
  if (outcome !== 'enabled') console.error('tempo_managed_schedule_' + outcome);
}
