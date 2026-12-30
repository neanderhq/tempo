// Dates and times as a person's own clock shows them. The browser's zone is never used for tracked time.
export function partsIn(moment: Date | string | number, zone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(moment)).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** The moment at which a clock in this zone shows this day and time. When the clock is put back, the first of the two. Null for a time that is skipped. */
export function momentIn(date: string, time: string, zone: string) {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(wanted)) return null;
  for (const hours of [14, 13, 12, 11, 10, 9.5, 9, 8.75, 8, 7, 6.5, 6, 5.75, 5.5, 5, 4.5, 4, 3.5, 3, 2, 1, 0, -1, -2, -2.5, -3, -3.5, -4, -5, -6, -7, -8, -9, -9.5, -10, -11, -12, 12.75, 13.75, 10.5]
    .map((offset) => wanted - offset * 3_600_000).sort((a, b) => a - b)) {
    const shown = partsIn(hours, zone);
    if (shown.date === date && shown.time === time) return new Date(hours);
  }
  return null;
}

/** "17:30", "1730", "5:30 pm" and "9" all name a time of day. */
export function readClock(text: string) {
  const match = /^\s*(\d{1,2})(?:[:.h]?([0-5]\d))?\s*(am|pm|a|p)?\s*$/i.exec(text);
  if (!match) return null;
  let hour = Number(match[1]);
  const half = match[3]?.[0].toLowerCase();
  if (half && (hour < 1 || hour > 12)) return null;
  if (half === 'p' && hour < 12) hour += 12;
  if (half === 'a' && hour === 12) hour = 0;
  return hour > 23 ? null : `${String(hour).padStart(2, '0')}:${match[2] ?? '00'}`;
}

export const zoneCity = (zone: string) => (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ');

/** Every zone of this browser with the difference to world time, such as "Europe/Rome" and "GMT+1". */
export function allZones() {
  const names = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return names.includes('UTC') ? names : ['UTC', ...names];
}
export function zoneOffset(zone: string, at = new Date()) {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? ''; } catch { return ''; }
}
