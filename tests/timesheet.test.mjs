import assert from 'node:assert/strict';
import { test } from 'node:test';
import { weekDates, weekStartForDate } from '../app/lib/timesheet-calendar.ts';

test('weekly boundaries follow the company week start and always contain seven days', () => {
  assert.equal(weekStartForDate('2026-11-22', 1), '2026-11-16');
  assert.equal(weekStartForDate('2026-11-22', 0), '2026-11-22');
  assert.deepEqual(weekDates('2026-11-16'), ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22']);
});

