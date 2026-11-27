import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replayOrStore, timerRequestKey } from '../app/lib/timer.ts';

test('the same timer request id replays the original result', () => {
  const store = new Map();
  let creates = 0;
  const key = timerRequestKey('company-a', 'member-a', 'start-1');
  const first = replayOrStore(store, key, () => { creates += 1; return { timerId: 'timer-1', status: 'started' }; });
  const second = replayOrStore(store, key, () => { creates += 1; return { timerId: 'timer-2', status: 'started' }; });
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.deepEqual(second.value, first.value);
  assert.equal(creates, 1);
});

import { elapsedClock, pluralCount } from '../app/lib/display.ts';
test('live timer elapsed time formats as h:mm:ss and never runs backwards', () => {
  assert.equal(elapsedClock('2026-11-27T10:00:00Z', '2026-11-27T11:02:03Z'), '1:02:03');
  assert.equal(elapsedClock('2026-11-27T10:00:00Z', '2026-11-27T09:00:00Z'), '0:00:00');
});
test('entry, person and project counts use the requested singular and plural forms', () => {
  assert.deepEqual([pluralCount(1, 'entry', 'entries'), pluralCount(2, 'entry', 'entries'), pluralCount(1, 'person', 'people'), pluralCount(2, 'person', 'people'), pluralCount(1, 'project', 'projects'), pluralCount(2, 'project', 'projects')], ['1 entry', '2 entries', '1 person', '2 people', '1 project', '2 projects']);
});
