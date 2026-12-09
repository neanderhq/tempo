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
