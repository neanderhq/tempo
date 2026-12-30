export function pluralCount(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
export function elapsedClock(startedAt: string | Date, now: number | Date) {
  const seconds = Math.max(0, Math.floor((new Date(now).getTime() - new Date(startedAt).getTime()) / 1000));
  return `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

const utcDay = (date: string) => new Date(`${date}T00:00:00Z`);
const say = (date: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(date);
/** "Dec 29, 2026", the same for everybody. */
export const dayName = (date: string) => say(utcDay(date), { month: 'short', day: 'numeric', year: 'numeric' });
/** "Tue, Dec 29" for a day inside a week that is already named. */
export const shortDay = (date: string) => say(utcDay(date), { weekday: 'short', month: 'short', day: 'numeric' });
/** "Oct 5 – 11, 2026" for the seven days from this date. */
export function weekLabel(start: string) {
  const first = utcDay(start), last = new Date(first.getTime() + 6 * 86_400_000);
  const sameYear = first.getUTCFullYear() === last.getUTCFullYear(), sameMonth = sameYear && first.getUTCMonth() === last.getUTCMonth();
  return `${say(first, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })} – ${say(last, { ...(sameMonth ? {} : { month: 'short' }), day: 'numeric' })}, ${last.getUTCFullYear()}`;
}
