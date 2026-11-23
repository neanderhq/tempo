import { PRODUCT_NAME } from './email-template';

export type SendResult = { status: 'provider_accepted' | 'retry' | 'failed' | 'uncertain' | 'not_configured' | 'qa_blocked'; detail: string; providerId?: string };

export function mailProvider(env: Record<string, string | undefined> = process.env) {
  return env.RESEND_API_KEY ? 'resend' as const : null;
}

// EMAIL_FROM may be a bare address or "Name <address>"; Tempo always sends as "Tempo <address>".
function senderAddress(env: Record<string, string | undefined>) {
  const raw = env.EMAIL_FROM?.trim() ?? '';
  const address = (raw.match(/<([^<>]+)>\s*$/)?.[1] ?? raw).trim();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address) ? address : null;
}

export function mailConfigured(env: Record<string, string | undefined> = process.env) {
  return Boolean(mailProvider(env) && senderAddress(env) && env.EMAIL_DISPATCH_ENABLED === '1');
}

export async function providerSend(input: { to: string; subject: string; text: string; html: string; key: string }, transport: typeof fetch = fetch, env: Record<string, string | undefined> = process.env): Promise<SendResult> {
  // Synthetic QA addresses never leave the app, whatever the configuration.
  if (input.to.toLowerCase().endsWith('.test')) return { status: 'qa_blocked', detail: 'Not sent: .test address' };
  if (!mailConfigured(env)) return { status: 'not_configured', detail: 'Not sent: RESEND_API_KEY, EMAIL_FROM or EMAIL_DISPATCH_ENABLED=1 is missing' };
  try {
    // Resend keeps the Idempotency-Key for 24 hours, so a retried job cannot send the same email twice.
    const response = await transport('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': input.key },
      body: JSON.stringify({ from: `${PRODUCT_NAME} <${senderAddress(env)}>`, to: [input.to], subject: input.subject, text: input.text, html: input.html }),
    });
    if (response.ok) {
      const value = await response.json().catch(() => null) as { id?: unknown } | null;
      if (!value?.id) return { status: 'uncertain', detail: 'Provider accepted without a message id; check Resend before any resend' };
      return { status: 'provider_accepted', detail: 'Accepted by provider; inbox delivery unverified', providerId: String(value.id) };
    }
    return { status: response.status === 409 || response.status === 429 || response.status >= 500 ? 'retry' : 'failed', detail: `Provider HTTP ${response.status}` };
  } catch (error) {
    // Network errors and timeouts retry under the same Idempotency-Key, which Resend deduplicates.
    return { status: 'retry', detail: `Provider unreachable: ${error instanceof Error ? error.name : 'error'}` };
  }
}
