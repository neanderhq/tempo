import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';

// This fixture models the documented receipt API and controlled SES outcomes.
export async function startManagedEmailFixture({ autoAccept = false } = {}) {
  const calls = [];
  const inbox = [];
  const jobs = new Map();
  let fault;
  let clock = Math.floor(Date.now() / 1000);
  let messageId = 0;
  const payload = (job) => {
    if (job.status === 'accepted') return { status: job.status, provider_message_id: job.providerId };
    if (job.status === 'rejected') return { status: job.status, error_code: 'FixtureRejected' };
    if (job.status === 'uncertain' && job.retryAt) return { status: job.status, retry_at: job.retryAt };
    return { status: job.status };
  };
  function attempt(key, outcome) {
    const job = jobs.get(key);
    assert.ok(job);
    if (['accepted', 'rejected', 'expired'].includes(job.status) || !job.retryAt || clock < job.retryAt) return false;
    if (outcome === 'before-acceptance') {
      job.retryAt = clock + 60;
      return false;
    }
    const providerId = 'ses-fixture-' + ++messageId;
    job.submissions.push(providerId);
    inbox.push({ key, providerId, ...JSON.parse(job.rawBody) });
    if (outcome === 'after-acceptance') {
      job.status = 'uncertain';
      job.retryAt = job.submissions.length === 1 ? clock + 120 : undefined;
    } else {
      job.status = 'accepted';
      job.providerId = providerId;
    }
    return true;
  }
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString();
    const { method, url: path } = request;
    const key = method === 'POST' ? request.headers['idempotency-key'] : decodeURIComponent(path.split('/').at(-1));
    const authorization = request.headers.authorization;
    calls.push({ method, path, key, authorization, rawBody, body: rawBody ? JSON.parse(rawBody) : null });
    const send = (status, data) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(data));
    };
    if (!authorization?.includes('/us-east-1/execute-api/aws4_request') || !key) {
      return send(403, { error: 'Fixture requires a signed request and a key' });
    }
    if (fault && fault.method === method) {
      const mode = fault.mode;
      fault = undefined;
      if (mode === 'before-save') return request.socket.destroy();
      if (mode === 'unavailable') return send(503, { error: 'Fixture unavailable' });
      if (mode === 'denied') return send(403, { error: 'Fixture denied' });
      if (mode === 'bad-receipt') return send(200, { status: 'accepted' });
      if (mode === 'invalid') return send(400, { error: 'Invalid email request' });
      if (mode === 'conflict') return send(409, { error: 'Attempt key already used for a different message' });
      if (mode === 'after-save') {
        if (!jobs.has(key)) jobs.set(key, { rawBody, status: 'queued', retryAt: clock, submissions: [] });
        return request.socket.destroy();
      }
    }
    const job = jobs.get(key);
    if (method === 'GET') return job ? send(200, payload(job)) : send(404, { error: 'Unknown send attempt' });
    if (job) return job.rawBody === rawBody ? send(200, payload(job)) : send(409, { error: 'Attempt key already used for a different message' });
    jobs.set(key, { rawBody, status: 'queued', retryAt: clock, submissions: [] });
    if (autoAccept) attempt(key, 'accepted');
    return send(202, { status: 'queued' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    environment: {
      NEANDER_EMAIL_API_URL: `http://127.0.0.1:${server.address().port}`,
      AWS_ACCESS_KEY_ID: 'tempo-test-key',
      AWS_SECRET_ACCESS_KEY: 'fictional-fixture-secret',
      AWS_SESSION_TOKEN: 'fictional-fixture-session',
      AWS_REGION: 'us-east-1',
    },
    calls, inbox, jobs, attempt,
    failNext: (method, mode) => { fault = { method, mode }; },
    advance: (seconds) => { clock += seconds; },
    finish: (key, status) => {
      const job = jobs.get(key);
      assert.ok(job);
      job.status = status;
      job.retryAt = undefined;
    },
    feedback: (key, submission) => {
      const job = jobs.get(key);
      assert.ok(job.submissions[submission]);
      if (job.status === 'uncertain') {
        job.status = 'accepted';
        job.providerId = job.submissions[submission];
      }
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
