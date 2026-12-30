// One layout for every Tempo email: product header, heading, short body, an action button
// and a footer, plus a matching plain-text version. Every user-supplied value is escaped.
export const PRODUCT_NAME = 'Neander Time Tracking';

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const copy: Record<string, { heading: string; action: string }> = {
  invitation: { heading: "You're invited to a Neander Time Tracking workspace", action: 'Accept invitation' },
  password_reset: { heading: 'Reset your password', action: 'Choose a new password' },
  submission_due: { heading: 'Your timesheet is due', action: 'Open Neander Time Tracking' },
  week_returned: { heading: 'Your week needs a change', action: 'Open this week' },
  week_reopened: { heading: 'Your week is open again', action: 'Open this week' },
  review_due: { heading: 'A timesheet is waiting for your review', action: 'Review timesheets' },
};

const companyNameLimit = 120;
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

function companyLabel(company: string) {
  const name = company.trim().replace(/\s+/g, ' ');
  if (name.length <= companyNameLimit) return name;
  let end = 0;
  for (const { index, segment } of graphemes.segment(name)) {
    const next = index + segment.length;
    if (next >= companyNameLimit) break;
    end = next;
  }
  return `${name.slice(0, end).trimEnd()}…`;
}

export function renderEmail(input: { kind: string; subject: string; text: string; link?: string | null; company?: string | null; logo?: string | null; templateVersion?: 2 | 3 }) {
  if (input.templateVersion === 3) return familyEmail(input);
  const c = copy[input.kind] ?? { heading: input.subject, action: 'Open Neander Time Tracking' };
  const link = input.link && /^https?:\/\//.test(input.link) ? input.link : null;
  // Unversioned jobs may already have reached Resend under their existing key.
  const modern = input.templateVersion === 2;
  const company = modern ? companyLabel(input.company ?? '') : input.company?.trim();
  const footer = `Sent by ${PRODUCT_NAME}${company ? ` on behalf of ${company}` : ''}. If you were not expecting this email, you can ignore it.`;
  const color = modern ? '#225e50' : '#2563eb';
  const background = modern ? '#f5f8f5' : '#f4f5f7';
  const wrap = modern ? ';overflow-wrap:anywhere;word-wrap:break-word;word-break:break-word' : '';
  const tableLayout = modern ? ';table-layout:fixed' : '';
  const language = modern ? ' lang="en"' : '';
  const focus = modern ? `<style>a:focus{outline:2px solid ${color};outline-offset:3px}</style>` : '';
  const preview = modern ? `\n<div data-preview aria-hidden="true" style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(input.text)}</div>` : '';
  const buttonHeight = modern ? 'line-height:20px;' : '';
  const html = `<!doctype html><html${language}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.subject)}</title>${focus}</head>
<body style="margin:0;padding:0;background:${background};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2937">${preview}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${background};padding:32px 12px${tableLayout}"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border-top:4px solid ${color}${tableLayout}">
<tr><td style="padding:28px 32px 8px"><div style="font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:${color}">${PRODUCT_NAME}</div></td></tr>
<tr><td style="padding:8px 32px 0${wrap}"><h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#111827">${escapeHtml(c.heading)}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#374151">${escapeHtml(input.text)}</p></td></tr>
${link ? `<tr><td style="padding:0 32px 28px${wrap}"><a href="${escapeHtml(link)}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;${buttonHeight}padding:12px 22px;border-radius:8px">${escapeHtml(c.action)}</a>
<p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#6b7280">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all;color:#374151">${escapeHtml(link)}</span></p></td></tr>` : ''}
<tr><td style="padding:16px 32px 24px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280${wrap}">${escapeHtml(footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [PRODUCT_NAME, '', c.heading, '', input.text, '', link ? `${c.action}: ${link}` : '', '', '--', footer].filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n').trim();
  return { html, text };
}

const button: Record<string, string> = { submission_due: 'Open this week', review_due: 'Open approvals' };
/** The look of today: the company on top with its logo, one blue button, the product at the foot. */
function familyEmail(input: { kind: string; subject: string; text: string; link?: string | null; company?: string | null; logo?: string | null }) {
  const c = copy[input.kind] ?? { heading: input.subject, action: `Open ${PRODUCT_NAME}` }, company = companyLabel(input.company ?? '');
  const heading = input.kind === 'invitation' ? `Join ${company || 'your team'} in ${PRODUCT_NAME}` : c.heading, action = button[input.kind] ?? c.action;
  const link = input.link && /^https?:\/\//.test(input.link) ? input.link : null, logo = input.logo && /^https:\/\//.test(input.logo) ? input.logo : null;
  const footer = `Sent by ${PRODUCT_NAME}${company ? ` on behalf of ${company}` : ''}. If you were not expecting this email, you can ignore it.`;
  const wrap = 'overflow-wrap:anywhere;word-break:break-word', font = "font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(input.subject)}</title><style>a:focus{outline:2px solid #93b4f5;outline-offset:3px}</style></head>
<body style="margin:0;padding:0;background:#f5f5f5;${font};color:#171717">
<div data-preview aria-hidden="true" style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(input.text)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f5;table-layout:fixed"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e5e5e5;border-radius:12px;table-layout:fixed">
<tr><td style="padding:28px 32px 0;font-size:15px;line-height:24px;font-weight:600;${wrap}">${logo ? `<img src="${escapeHtml(logo)}" alt="" height="28" style="height:28px;width:auto;max-width:120px;margin-right:10px;vertical-align:middle;border:0">` : ''}<span style="vertical-align:middle">${escapeHtml(company || PRODUCT_NAME)}</span></td></tr>
<tr><td style="padding:20px 32px 0;${wrap}"><h1 style="margin:0 0 10px;font-size:22px;line-height:30px;font-weight:600">${escapeHtml(heading)}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:24px;color:#404040">${escapeHtml(input.text)}</p></td></tr>
${link ? `<tr><td style="padding:0 32px 28px;${wrap}"><a href="${escapeHtml(link)}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-weight:500;font-size:14px;line-height:20px;padding:10px 16px;border-radius:8px">${escapeHtml(action)}</a>
<p style="margin:18px 0 0;font-size:12px;line-height:18px;color:#666666">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all;color:#404040">${escapeHtml(link)}</span></p></td></tr>` : ''}
<tr><td style="padding:16px 32px 22px;border-top:1px solid #e5e5e5;font-size:12px;line-height:18px;color:#666666;${wrap}">${escapeHtml(footer)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [company || PRODUCT_NAME, '', heading, '', input.text, ...(link ? ['', `${action}: ${link}`] : []), '', '--', footer].join('\n');
  return { html, text };
}
