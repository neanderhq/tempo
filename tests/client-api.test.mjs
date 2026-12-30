import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

// The browser helper every screen uses: refused requests become a clear message and keep unsent input on screen.
const { ApiError, apiDownload, apiRequest, describeApiError, errorDetail, sendJson } = await import('../app/lib/client-api.ts');

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const respond = (status, body, headers = {}) => { globalThis.fetch = async () => new Response(body, { status, headers }); };

test('a refusal is the server’s own sentence, and without one it says what to do', () => {
  assert.equal(describeApiError(400, 'Duration must be between one second and 24 hours.'), 'Duration must be between one second and 24 hours.');
  assert.equal(describeApiError(403, 'Insufficient role'), 'Your role does not allow this. Ask an admin.');
  assert.equal(describeApiError(409, 'The company cutoff locks this date'), 'The company cutoff locks this date.');
  assert.match(describeApiError(409), /Refresh the page and try again\. What you entered is still here\.$/);
  assert.match(describeApiError(500), /went wrong on our side/);
  assert.doesNotMatch(describeApiError(500, 'stack trace at db.ts'), /stack trace/);
});

test('error details come from JSON error, Better Auth message or plain text, without markup', () => {
  assert.equal(errorDetail('{"error":"Timesheet changed in another tab."}'), 'Timesheet changed in another tab.');
  assert.equal(errorDetail('{"message":"Invalid email or password"}'), 'Invalid email or password');
  assert.equal(errorDetail('Insufficient role'), 'Insufficient role');
  assert.equal(errorDetail('<b>Bad</b>  request'), 'Bad request');
  assert.equal(errorDetail('x'.repeat(400)).length, 238);
});

test('apiRequest rejects a 409 with a readable ApiError that keeps the server body for recovery', async () => {
  respond(409, JSON.stringify({ error: 'Timesheet changed in another tab.', currentData: { version: 3 }, unsentInput: { comment: 'fix Tuesday' } }), { 'content-type': 'application/json' });
  await assert.rejects(sendJson('/api/timesheets', 'POST', { action: 'return' }), (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 409);
    assert.match(error.message, /^Timesheet changed in another tab\.$/);
    assert.deepEqual(error.body.unsentInput, { comment: 'fix Tuesday' });
    return true;
  });
});

test('apiRequest turns plain-text 403 and network failures into messages', async () => {
  respond(403, 'Insufficient role');
  await assert.rejects(apiRequest('/api/review'), { status: 403, message: 'Your role does not allow this. Ask an admin.' });
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(apiRequest('/api/me'), { status: 0, message: /^No connection\./ });
});

test('apiRequest retains actionable details from a plain-text setup failure', async () => {
  const detail = 'The sign-in link is invalid or expired. Request a new link.';
  respond(401, detail);
  await assert.rejects(apiRequest('/api/setup'), { status: 401, detail });
});

test('apiRequest sends JSON with the chosen company and returns the parsed body', async () => {
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return Response.json({ ok: true }); };
  globalThis.localStorage = { getItem: () => '7f8c1f6e-0000-4000-8000-000000000001' };
  try { assert.deepEqual(await sendJson('/api/clients', 'POST', { name: 'Acme' }), { ok: true }); }
  finally { delete globalThis.localStorage; }
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.body, '{"name":"Acme"}');
  assert.equal(seen.init.headers.get('content-type'), 'application/json');
  assert.equal(seen.init.headers.get('x-company-id'), '7f8c1f6e-0000-4000-8000-000000000001');
});

test('downloads keep the Tempo export filename and report refusals', async () => {
  respond(200, '﻿"entry_id"\r\n', { 'content-disposition': 'attachment; filename="tempo-entries.csv"' });
  const file = await apiDownload('/api/exports?kind=entries&from=2026-11-01&to=2026-11-07');
  assert.equal(file.filename, 'tempo-entries.csv');
  assert.match(await file.blob.text(), /entry_id/);
  respond(400, '{"error":"from and to are required."}');
  await assert.rejects(apiDownload('/api/exports?kind=entries'), { status: 400, message: 'from and to are required.' });
});
