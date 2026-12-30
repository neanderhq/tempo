import { ValidationError } from './validation';

const MAX_SECONDS_PER_DAY = 86_400;

export type CapturedInterval = {
  workDate: string;
  seconds: number;
  startedAt: Date;
  endedAt: Date;
};

/** Reads what people type for a length of time: 1:30, 1.5, 1,5, 1.5h, 90m, 1h 30m, 1h30 or 45 min. */
export function parseDuration(value: string): number {
  const input = value.trim().toLowerCase().replace(/\s+/g, ' ');
  const clock = /^(\d+):([0-5]\d)(?::([0-5]\d))?$/.exec(input);
  const words = /^(?:(\d+) ?(?:h|hr|hrs|hour|hours) ?)?(?:(\d+) ?(?:m|min|mins|minute|minutes)?)?$/.exec(input);
  let seconds: bigint;

  if (clock) {
    if (clock[1].length > 12) throw new ValidationError('Enter more than nothing and at most 24 hours.');
    seconds = BigInt(clock[1]) * 3600n + BigInt(clock[2]) * 60n + BigInt(clock[3] ?? '0');
  } else if (words && /[a-z]/.test(input) && (words[1] ?? words[2] ?? '').length < 13 && (words[2] ?? '').length < 13) {
    seconds = BigInt(words[1] ?? '0') * 3600n + BigInt(words[2] ?? '0') * 60n;
  } else {
    const decimal = /^(\d+)(?:[.,](\d+))? ?(h|hr|hrs|hour|hours|m|min|mins|minute|minutes)?$/.exec(input);
    if (!decimal) throw new ValidationError('Enter the time like 1:30, 1.5 or 45m.');
    const fraction = decimal[2] ?? '', unit = decimal[3]?.startsWith('m') ? 60n : 3600n;
    if (fraction.length > 12 || decimal[1].length > 12) throw new ValidationError('Enter a shorter number, for example 1.5.');
    const denominator = 10n ** BigInt(fraction.length), numerator = (BigInt(decimal[1]) * denominator + BigInt(fraction || '0')) * unit;
    if (numerator % denominator !== 0n) throw new ValidationError('Enter a shorter number, for example 1.33.');
    seconds = numerator / denominator;
  }

  if (seconds < 1n || seconds > BigInt(MAX_SECONDS_PER_DAY)) throw new ValidationError('Enter more than nothing and at most 24 hours.');
  return Number(seconds);
}

export function intervalsOverlap(
  first: { start: Date; end: Date },
  second: { start: Date; end: Date },
): boolean {
  const firstStart = first.start.getTime();
  const firstEnd = first.end.getTime();
  const secondStart = second.start.getTime();
  const secondEnd = second.end.getTime();
  if (![firstStart, firstEnd, secondStart, secondEnd].every(Number.isFinite) ||
      firstStart >= firstEnd || secondStart >= secondEnd) {
    throw new ValidationError('Intervals must have valid start and end times.');
  }
  return firstStart < secondEnd && secondStart < firstEnd;
}

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const result = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return { year: Number(result.year), month: Number(result.month), day: Number(result.day), hour: Number(result.hour), minute: Number(result.minute), second: Number(result.second) };
}

function offsetMinutes(date: Date, timeZone: string) {
  const label = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(date).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  const match = /^GMT(?:(\+|−|-)(\d{1,2})(?::(\d{2}))?)?$/.exec(label);
  if (!match) throw new ValidationError(`Unsupported timezone offset: ${label}`);
  if (!match[1]) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0);
  return match[1] === '+' ? minutes : -minutes;
}

function localMidnight(year: number, month: number, day: number, timeZone: string) {
  const guess = new Date(Date.UTC(year, month - 1, day));
  let candidate = new Date(guess.getTime() - offsetMinutes(guess, timeZone) * 60_000);
  candidate = new Date(guess.getTime() - offsetMinutes(candidate, timeZone) * 60_000);
  return candidate;
}

export function splitByLocalDate(start: Date, end: Date, timeZone: string): CapturedInterval[] {
  const startMs = start.getTime();
  const endMs = end.getTime();
  if (![startMs, endMs].every(Number.isFinite) || startMs >= endMs) throw new ValidationError('Intervals must have valid start and end times.');
  if (endMs - startMs > MAX_SECONDS_PER_DAY * 1000) throw new ValidationError('One entry can hold up to 24 hours.');
  try { new Intl.DateTimeFormat('en-US', { timeZone }).format(start); } catch { throw new ValidationError('Invalid IANA timezone.'); }

  const segments: CapturedInterval[] = [];
  let cursor = new Date(startMs);
  while (cursor.getTime() < endMs) {
    const parts = localParts(cursor, timeZone);
    const dateText = `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
    const nextMidnight = localMidnight(parts.year, parts.month, parts.day + 1, timeZone);
    const segmentEnd = new Date(Math.min(endMs, nextMidnight.getTime()));
    const seconds = Math.round((segmentEnd.getTime() - cursor.getTime()) / 1000);
    if (seconds < 1) throw new ValidationError('Interval resolution is less than one second.');
    segments.push({ workDate: dateText, seconds, startedAt: cursor, endedAt: segmentEnd });
    cursor = segmentEnd;
  }
  return segments;
}

export function validateCapturedInterval(start: Date, end: Date) {
  const elapsed = end.getTime() - start.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 1000) throw new ValidationError('End time must be after start time.');
  if (elapsed > MAX_SECONDS_PER_DAY * 1000) throw new ValidationError('One entry can hold up to 24 hours.');
  return Math.round(elapsed / 1000);
}
