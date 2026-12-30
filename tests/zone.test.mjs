import assert from 'node:assert/strict';
import { test } from 'node:test';

const { momentIn, partsIn, readClock } = await import('../app/lib/zone.ts');
const { workingTimezone } = await import('../app/lib/validation.ts');
const { weekLabel } = await import('../app/lib/display.ts');

test('a day and time on somebody’s clock become the right moment, also around clock changes', () => {
  for (const [zone, date, time, iso] of [
    ['Europe/Rome', '2026-12-29', '17:30', '2026-12-29T16:30:00.000Z'], ['Europe/Rome', '2026-07-01', '00:15', '2026-06-30T22:15:00.000Z'],
    ['Asia/Kolkata', '2026-12-29', '09:00', '2026-12-29T03:30:00.000Z'], ['Asia/Kathmandu', '2026-12-29', '09:00', '2026-12-29T03:15:00.000Z'],
    ['Pacific/Kiritimati', '2026-12-29', '09:00', '2026-12-28T19:00:00.000Z'], ['Pacific/Chatham', '2026-12-29', '09:00', '2026-12-28T19:15:00.000Z'],
    ['America/St_Johns', '2026-12-29', '09:00', '2026-12-29T12:30:00.000Z'], ['UTC', '2026-12-29', '23:59', '2026-12-29T23:59:00.000Z'],
    // This time happens twice; the first one counts.
    ['Europe/Rome', '2026-10-25', '02:30', '2026-10-25T00:30:00.000Z'],
  ]) {
    assert.equal(momentIn(date, time, zone)?.toISOString(), iso, `${zone} ${date} ${time}`);
    assert.deepEqual(partsIn(iso, zone), { date, time });
  }
  assert.equal(momentIn('2026-03-29', '02:30', 'Europe/Rome'), null);
});

test('times are read the way people write them', () => {
  for (const [text, time] of [['17:30', '17:30'], ['1730', '17:30'], ['17.30', '17:30'], ['9', '09:00'], ['5:30 pm', '17:30'], ['12am', '00:00'], ['12 pm', '12:00']]) assert.equal(readClock(text), time, text);
  for (const text of ['', '25:00', '17:75', 'noon', '13pm', '0am']) assert.equal(readClock(text), null, text);
});

test('the first zone that works is used, and weeks read the same everywhere', () => {
  assert.equal(workingTimezone('Italy/Rome', 'Europe/Rome'), 'Europe/Rome');
  assert.equal(workingTimezone(null, undefined), 'UTC');
  assert.equal(weekLabel('2026-10-05'), 'Oct 5 – 11, 2026');
  assert.equal(weekLabel('2026-12-28'), 'Dec 28, 2026 – Jan 3, 2027');
});
