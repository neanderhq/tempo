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

/** "7h 30m". Less than a minute is still time. */
export function formatHours(seconds: number) {
  if (seconds > 0 && seconds < 60) return '< 1m';
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60).toString().padStart(2, '0')}m`;
}
/** "12m" or "1h 05m", for a short message. */
export const shortLength = (seconds: number) => seconds < 60 ? 'Less than a minute' : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : formatHours(seconds);
/** What stands where the project's name will be. */
export const noProject = 'No project yet';
/** Calendar days are plain YYYY-MM-DD words. Counting happens in world time, so no clock can shift them. */
export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10);
}
export const weekdayShort = (date: string) => say(utcDay(date), { weekday: 'short' });
export const weekdayLong = (date: string) => say(utcDay(date), { weekday: 'long' });
export const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** "Dec 29, 2026, 14:05" on this person's clock. */
export function momentName(moment: string | Date, zone: string) {
  return new Intl.DateTimeFormat('en-US', { timeZone: zone, month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(moment));
}
export const clockName = (moment: string | Date, zone: string) => new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(moment));

/** The day a week's reminder goes out. The last three days of a week count in the week itself; any other day means the one after it has ended. */
export function reminderDay(week: string, weekStart: number, weekday: number) {
  const offset = (weekday - weekStart + 7) % 7;
  return addDays(week, offset >= 4 ? offset : offset + 7);
}
