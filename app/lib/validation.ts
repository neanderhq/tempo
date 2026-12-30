export class ValidationError extends Error {}

export function isValidTimezone(timezone: unknown): timezone is string {
  if (typeof timezone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** The first zone that works. A name saved before zones were checked must never stop somebody from working. */
export function workingTimezone(...zones: (string | null | undefined)[]) {
  return zones.find(isValidTimezone) ?? 'UTC';
}
