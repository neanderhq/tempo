import assert from 'node:assert/strict';
import { test } from 'node:test';

function startTimer(state, memberId, requestId) {
  const requestKey = `${memberId}:${requestId}`;
  if (state.requests.has(requestKey)) return state.requests.get(requestKey);
  if (state.running.has(memberId)) throw new Error('A timer is already running for this member.');
  const timer = { id: `timer-${state.nextId++}`, memberId, requestId };
  state.running.set(memberId, timer);
  state.requests.set(requestKey, timer);
  return timer;
}

test('the integration contract permits one running timer per member and retries safely', () => {
  const state = { nextId: 1, running: new Map(), requests: new Map() };
  const first = startTimer(state, 'member-a', 'request-1');
  assert.equal(startTimer(state, 'member-a', 'request-1'), first);
  assert.throws(() => startTimer(state, 'member-a', 'request-2'), /already running/);
  const otherMember = startTimer(state, 'member-b', 'request-2');
  assert.notEqual(otherMember.id, first.id);
});
