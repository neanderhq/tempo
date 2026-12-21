import assert from 'node:assert/strict';
import { test } from 'node:test';
import { intervalsOverlap, parseDuration, splitByLocalDate } from '../app/lib/time.ts';

test('duration parsing preserves exact whole seconds', () => {
  assert.equal(parseDuration('1:30'), 5400);
  assert.equal(parseDuration('1:30:01'), 5401);
  assert.equal(parseDuration(' 1.25 '), 4500);
  assert.equal(parseDuration('0.01'), 36);
  assert.equal(parseDuration('24:00'), 86400);
  for (const value of ['0', '24:01', '24:00:01', '1:60', '0:00:60', '-1', '1.0001', '1e2', '']) {
    assert.throws(() => parseDuration(value), value);
  }
});

test('intervals overlap only when their elapsed times intersect', () => {
  const interval = (start, end) => ({ start: new Date(start), end: new Date(end) });
  const first = interval('2026-03-29T00:30:00Z', '2026-03-29T01:30:00Z');
  assert.equal(intervalsOverlap(first, interval('2026-03-29T01:00:00Z', '2026-03-29T02:00:00Z')), true);
  assert.equal(intervalsOverlap(first, interval('2026-03-29T01:30:00Z', '2026-03-29T02:00:00Z')), false);
  assert.throws(() => intervalsOverlap(first, interval('invalid', '2026-03-29T02:00:00Z')));
  assert.throws(() => intervalsOverlap(first, interval('2026-03-29T02:00:00Z', '2026-03-29T02:00:00Z')));
});

test('splits at the member local midnight across a spring DST change', () => {
  const parts = splitByLocalDate(new Date('2026-03-08T04:30:00Z'), new Date('2026-03-08T06:30:00Z'), 'America/New_York');
  assert.deepEqual(parts.map(({ workDate, seconds }) => ({ workDate, seconds })), [
    { workDate: '2026-03-07', seconds: 1800 },
    { workDate: '2026-03-08', seconds: 5400 },
  ]);
});

test('keeps the real elapsed duration through the fall DST repeat hour', () => {
  const parts = splitByLocalDate(new Date('2026-11-01T04:30:00Z'), new Date('2026-11-01T07:30:00Z'), 'America/New_York');
  assert.deepEqual(parts.map(({ workDate, seconds }) => ({ workDate, seconds })), [{ workDate: '2026-11-01', seconds: 10_800 }]);
});
