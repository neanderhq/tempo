export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { requireAuthSecretAtStartup } = await import('./app/lib/auth-secret');
  requireAuthSecretAtStartup();
  // In-process scheduler for the running production server; POST /api/jobs/tick covers scaled-to-zero instances.
  if (process.env.NEXT_PHASE === 'phase-production-build' || process.env.NODE_ENV !== 'production' || !process.env.DATABASE_URL) return;
  const state = globalThis as typeof globalThis & { tempoScheduler?: ReturnType<typeof setInterval> };
  if (state.tempoScheduler) return;
  const { runJobs } = await import('./app/lib/jobs');
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runJobs(); } catch { console.error('tempo_scheduler_tick_failed'); } finally { running = false; }
  };
  state.tempoScheduler = setInterval(tick, 60_000);
  setTimeout(tick, 15_000);
}
