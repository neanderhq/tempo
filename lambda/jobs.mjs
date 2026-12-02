export async function handler(event) {
  const url = process.env.TEMPO_JOBS_URL;
  if (!url || typeof event?.token !== 'string' || event.token.length < 32) throw new Error('Invalid Tempo job invocation');
  const response = await fetch(url, {
    method: 'POST', headers: { authorization: `Bearer ${event.token}` },
    signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  if (!response.ok) throw new Error(`Tempo job invocation failed (HTTP ${response.status})`);
  return { status: 'completed' };
}
