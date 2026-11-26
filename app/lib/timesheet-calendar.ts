import { ValidationError } from './validation';

export function weekStartForDate(dateText: string, weekStart: number) {
  const date = new Date(`${dateText}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateText || !Number.isInteger(weekStart) || weekStart < 0 || weekStart > 6) throw new ValidationError('Invalid week date.');
  const day = date.getUTCDay();
  const delta = (day - weekStart + 7) % 7;
  date.setUTCDate(date.getUTCDate() - delta);
  return date.toISOString().slice(0, 10);
}

export function weekDates(start: string) {
  const base = new Date(`${start}T00:00:00Z`);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(base);
    date.setUTCDate(date.getUTCDate() + index);
    return date.toISOString().slice(0, 10);
  });
}
