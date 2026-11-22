export async function sendTempoEmail(input: { to: string; subject: string; html: string }) {
  if (input.to.toLowerCase().endsWith('.test')) return { delivered: false, reason: 'test-address' as const };
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV === 'production') throw new Error('RESEND_API_KEY is required for production email delivery.');
    console.info(`[Tempo] email preview for ${input.to}: ${input.subject}`);
    return { delivered: false, reason: 'missing-api-key' as const };
  }
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM ?? 'Tempo <noreply@example.com>', to: [input.to], subject: input.subject, html: input.html }),
  });
  if (!response.ok) throw new Error(`Tempo email delivery failed with status ${response.status}.`);
  return { delivered: true as const };
}
