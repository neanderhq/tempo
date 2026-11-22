export type TimerRequestValue = { timerId: string; status: 'started' | 'stopped' };

export function timerRequestKey(companyId: string, memberId: string, requestId: string) {
  return `${companyId}:${memberId}:${requestId}`;
}

export function replayOrStore<T>(store: Map<string, T>, key: string, create: () => T) {
  const existing = store.get(key);
  if (existing) return { replayed: true, value: existing };
  const value = create();
  store.set(key, value);
  return { replayed: false, value };
}
