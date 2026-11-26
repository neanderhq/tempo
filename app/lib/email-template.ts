// One layout for every Tempo email: product header, heading, short body, an action button
// and a footer, plus a matching plain-text version. Every user-supplied value is escaped.
export const PRODUCT_NAME = 'Tempo';

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const copy: Record<string, { heading: string; action: string }> = {
  invitation: { heading: "You're invited to a Tempo workspace", action: 'Accept invitation' },
  password_reset: { heading: 'Reset your password', action: 'Choose a new password' },
  submission_due: { heading: 'Your timesheet is due', action: 'Open Tempo' },
  review_due: { heading: 'A timesheet is waiting for your review', action: 'Review timesheets' },
};

export function renderEmail(input: { kind: string; subject: string; text: string; link?: string | null; company?: string | null }) {
  const c = copy[input.kind] ?? { heading: input.subject, action: 'Open Tempo' };
  const link = input.link && /^https?:\/\//.test(input.link) ? input.link : null;
  const company = input.company?.trim();
  const footer = `Sent by ${PRODUCT_NAME}${company ? ` on behalf of ${company}` : ''}. If you were not expecting this email, you can ignore it.`;
  const color = '#2563eb';
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border-top:4px solid ${color}">
<tr><td style="padding:28px 32px 8px"><div style="font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:${color}">${PRODUCT_NAME}</div></td></tr>
<tr><td style="padding:8px 32px 0"><h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#111827">${escapeHtml(c.heading)}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#374151">${escapeHtml(input.text)}</p></td></tr>
${link ? `<tr><td style="padding:0 32px 28px"><a href="${escapeHtml(link)}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px">${escapeHtml(c.action)}</a>
<p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#6b7280">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all;color:#374151">${escapeHtml(link)}</span></p></td></tr>` : ''}
<tr><td style="padding:16px 32px 24px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280">${escapeHtml(footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [PRODUCT_NAME, '', c.heading, '', input.text, '', link ? `${c.action}: ${link}` : '', '', '--', footer].filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n').trim();
  return { html, text };
}
