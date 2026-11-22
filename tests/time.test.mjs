import assert from 'node:assert/strict';
import { test } from 'node:test';
import { intervalsOverlap, parseDuration } from '../app/lib/time.ts';

test('duration parsing preserves exact whole seconds', () => {
  assert.equal(parseDuration('1:30'), 5400);
  assert.equal(parseDuration(' 1.25 '), 4500);
  assert.equal(parseDuration('0.01'), 36);
  assert.equal(parseDuration('24:00'), 86400);
  for (const value of ['0', '24:01', '1:60', '-1', '1.0001', '1e2', '']) {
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
