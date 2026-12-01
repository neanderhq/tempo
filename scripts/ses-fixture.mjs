import { createServer } from 'node:http';
import { once } from 'node:events';

export async function startSesFixture() {
  const calls = [];
  let mode = 'accept';
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body });
    if (mode === 'lost-reply') {
      request.socket.destroy();
      return;
    }
    const [status, payload] = {
      accept: [200, { MessageId: 'ses-fixture-' + calls.length }],
      'missing-receipt': [200, {}],
      throttle: [429, { message: 'Busy', __type: 'TooManyRequestsException' }],
      reject: [400, { message: 'Not accepted', __type: 'MessageRejected' }],
      'server-error': [503, { message: 'Unavailable', __type: 'ServiceUnavailableException' }],
    }[mode];
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(payload));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const environment = {
    AWS_ENDPOINT_URL: `http://127.0.0.1:${server.address().port}`,
    AWS_ACCESS_KEY_ID: 'tempo-test-key',
    AWS_SECRET_ACCESS_KEY: 'fictional-fixture-secret',
    AWS_REGION: 'us-east-1',
    AWS_SES_CONFIGURATION_SET: 'tempo-fixture',
    NEANDER_EMAIL_FROM: 'tempo@example.invalid',
  };
  return {
    environment, calls, setMode: value => { mode = value; },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
