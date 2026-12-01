import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { PRODUCT_NAME } from './email-template';

export type SendResult = {
  status: 'provider_accepted' | 'retry' | 'failed' | 'uncertain' | 'not_configured' | 'qa_blocked';
  detail: string;
  providerId?: string;
};

function mailConfig() {
  const region = process.env.AWS_REGION;
  const configuration = process.env.AWS_SES_CONFIGURATION_SET;
  const sender = process.env.NEANDER_EMAIL_FROM;
  return region && configuration && sender ? { region, configuration, sender } : null;
}

export async function providerSend(input: { to: string; subject: string; text: string; html: string; key: string }): Promise<SendResult> {
  if (input.to.toLowerCase().endsWith('.test')) return { status: 'qa_blocked', detail: 'Not sent: .test address' };
  const config = mailConfig();
  if (!config) return { status: 'not_configured', detail: 'Neander managed email is unavailable.' };

  const client = new SESv2Client({ region: config.region, maxAttempts: 1 });
  try {
    const reply = await client.send(new SendEmailCommand({
      FromEmailAddress: `${PRODUCT_NAME} <${config.sender}>`,
      ConfigurationSetName: config.configuration,
      Destination: { ToAddresses: [input.to] },
      Content: {
        Simple: {
          Subject: { Data: input.subject, Charset: 'UTF-8' },
          Body: { Text: { Data: input.text, Charset: 'UTF-8' }, Html: { Data: input.html, Charset: 'UTF-8' } },
        },
      },
    }), { abortSignal: AbortSignal.timeout(10000) });
    if (!reply.MessageId) return { status: 'uncertain', detail: 'SES returned no receipt. Delivery may have occurred.' };
    return { status: 'provider_accepted', detail: 'Accepted by SES. Inbox delivery is unconfirmed.', providerId: reply.MessageId };
  } catch (error) {
    const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    const status = failure.$metadata?.httpStatusCode;
    if (failure.name === 'TooManyRequestsException' || status === 429) {
      return { status: 'retry', detail: 'SES throttled the request before accepting it.' };
    }
    if (failure.name === 'CredentialsProviderError') return { status: 'not_configured', detail: 'The managed email identity is unavailable.' };
    if (status && status >= 400 && status < 500) return { status: 'failed', detail: `SES rejected the message (HTTP ${status}).` };
    // SES has no request idempotency key. A missing response cannot authorize a second send.
    return { status: 'uncertain', detail: 'SES acceptance could not be confirmed. Check delivery before sending again.' };
  } finally {
    client.destroy();
  }
}
