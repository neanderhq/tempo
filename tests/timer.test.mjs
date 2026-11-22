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
