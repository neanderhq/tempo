import { ValidationError } from './validation';

function calendarDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

export function isSupportedWeekDate(value: unknown, weekStart?: number): value is string {
  // All seven days must fit in the four-digit calendar used by Tempo.
  if (typeof value !== 'string' || value > '9999-12-25') return false;
  const date = calendarDate(value);
  return date !== null && (weekStart === undefined || date.getUTCDay() === weekStart);
}

export function weekStartForDate(dateText: string, weekStart: number) {
  const date = calendarDate(dateText);
  if (!date || !Number.isInteger(weekStart) || weekStart < 0 || weekStart > 6) throw new ValidationError('Invalid week date.');
  const day = date.getUTCDay();
  const delta = (day - weekStart + 7) % 7;
  date.setUTCDate(date.getUTCDate() - delta);
  const start = date.toISOString().slice(0, 10);
  if (!isSupportedWeekDate(start)) throw new ValidationError('Invalid week date.');
  return start;
}

export function weekDates(start: string) {
  const base = new Date(`${start}T00:00:00Z`);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(base);
    date.setUTCDate(date.getUTCDate() + index);
    return date.toISOString().slice(0, 10);
  });
}
