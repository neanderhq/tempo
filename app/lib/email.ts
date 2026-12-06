import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { Sha256Node } from '@smithy/core/checksum';
import { HttpRequest } from '@smithy/core/transport';
import { SignatureV4 } from '@smithy/signature-v4';

export type ManagedReceipt =
  | { status: 'queued' | 'expired' }
  | { status: 'accepted'; providerId: string }
  | { status: 'rejected'; code: string }
  | { status: 'uncertain'; retryAt?: number };

type Reply =
  | { receipt: ManagedReceipt }
  | { error: 'not_configured' | 'unavailable' | 'unknown_key' | 'invalid_request' | 'key_conflict' };

const credentials = defaultProvider();

function mailConfig() {
  const region = process.env.AWS_REGION;
  const apiUrl = process.env.NEANDER_EMAIL_API_URL;
  if (!region || !apiUrl) return null;
  const url = URL.parse(apiUrl);
  const localFixture = url?.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (!url || (url.protocol !== 'https:' && !localFixture) || url.username || url.password || url.search || url.hash) return null;
  return { region, url };
}

export function mailConfigured() {
  return Boolean(mailConfig());
}

export async function managedEmail(key: string, body?: string): Promise<Reply> {
  const config = mailConfig();
  if (!config) return { error: 'not_configured' };

  const { region, url } = config;
  url.pathname = url.pathname.replace(/\/$/, '') + (body === undefined ? '/v1/send/' + encodeURIComponent(key) : '/v1/send');
  const request = new HttpRequest({
    method: body === undefined ? 'GET' : 'POST',
    protocol: url.protocol, hostname: url.hostname, path: url.pathname,
    headers: body === undefined ? { host: url.host } : {
      host: url.host, 'content-type': 'application/json', 'idempotency-key': key,
    },
    body,
  });

  try {
    const signer = new SignatureV4({ service: 'execute-api', region, credentials, sha256: Sha256Node });
    const signed = await signer.sign(request);
    const response = await fetch(url, {
      method: signed.method, headers: signed.headers, body,
      redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404 && body === undefined) return { error: 'unknown_key' };
    if (response.status === 409 && body !== undefined) return { error: 'key_conflict' };
    if (response.status === 400 && body !== undefined) return { error: 'invalid_request' };
    if (response.status === 401 || response.status === 403) return { error: 'not_configured' };
    if (!response.ok) return { error: 'unavailable' };

    const value = await response.json() as { status?: unknown; provider_message_id?: unknown; error_code?: unknown; retry_at?: unknown } | null;
    switch (value?.status) {
      case 'queued':
      case 'expired':
        return { receipt: { status: value.status } };
      case 'accepted':
        if (typeof value.provider_message_id === 'string' && value.provider_message_id) {
          return { receipt: { status: 'accepted', providerId: value.provider_message_id } };
        }
        break;
      case 'rejected':
        if (typeof value.error_code === 'string' && /^[\w.:-]{1,100}$/.test(value.error_code)) {
          return { receipt: { status: 'rejected', code: value.error_code } };
        }
        break;
      case 'uncertain':
        return { receipt: {
          status: 'uncertain', retryAt: typeof value.retry_at === 'number' && Number.isFinite(value.retry_at) ? value.retry_at : undefined,
        } };
    }
    return { error: 'unavailable' };
  } catch (error) {
    return { error: error instanceof Error && error.name === 'CredentialsProviderError' ? 'not_configured' : 'unavailable' };
  }
}
