// Browser-side API helper shared by every Tempo screen. It turns error responses into a clear message;
// screens show that message and leave whatever the user typed in place so nothing has to be re-entered.
export const companyStorageKey = 'tempo.companyId';

export class ApiError extends Error {
  status: number;
  body: unknown;
  detail: string;
  constructor(status: number, message: string, body: unknown, detail = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.detail = detail;
  }
}

// Server errors arrive as { error }, Better Auth's { message } or plain text; keep only a short readable detail.
export function errorDetail(text: string) {
  let detail = text;
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown };
    detail = typeof body.error === 'string' ? body.error : typeof body.message === 'string' ? body.message : '';
  } catch { /* plain-text response */ }
  detail = detail.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return detail.length > 240 ? `${detail.slice(0, 237)}…` : detail;
}

const kept = 'What you entered is still here.';

// The server says what is wrong in its own words. Only when it says nothing does a general sentence stand here.
export function describeApiError(status: number, detail = '') {
  const reason = detail.trim() ? detail.trim().replace(/[.!?…]?$/, (end) => end || '.') : '';
  if (status === 401) return `You were signed out. Sign in again in another tab, then try once more. ${kept}`;
  if (status === 403) return reason === 'Insufficient role.' ? 'Your role does not allow this. Ask an admin.' : reason || 'You are not allowed to do this. Ask an admin.';
  if (status === 404) return reason || 'This is no longer there. Refresh the page.';
  if (status === 409) return reason || `Somebody changed this at the same time. Refresh the page and try again. ${kept}`;
  if (status === 410) return reason || 'This link no longer works. Ask for a new one.';
  if (status === 413) return 'This is too large. Send less at once.';
  if (status === 429) return reason || 'That was a lot at once. Wait a minute, then try again.';
  if (status >= 500) return `Something went wrong on our side. Try again in a moment. ${kept}`;
  return reason || `Please check what you entered. ${kept}`;
}

// The company this page was opened for. Another tab can work in another one without mixing the two up.
let working: string | null = null;
export const workIn = (companyId: string) => { working = companyId; };
/** Remembers the company for the next page and opens the first page in it. */
export function openCompany(companyId: string, to = '/') {
  try { localStorage.setItem(companyStorageKey, companyId); } catch { /* The cookie alone is enough. */ }
  document.cookie = `${companyStorageKey}=${encodeURIComponent(companyId)}; path=/; max-age=31536000; samesite=lax`;
  window.location.assign(to);
}
export function forgetCompany() {
  try { localStorage.removeItem(companyStorageKey); } catch { /* Nothing was kept. */ }
  document.cookie = `${companyStorageKey}=; path=/; max-age=0; samesite=lax`;
}

function headers(init?: RequestInit) {
  const result = new Headers(init?.headers);
  if (!result.has('content-type') && init?.body !== undefined) result.set('content-type', 'application/json');
  const companyId = working;
  if (companyId && !result.has('x-company-id')) result.set('x-company-id', companyId);
  return result;
}

async function failure(response: Response) {
  const text = await response.text();
  let body: unknown;
  try { body = JSON.parse(text); } catch { body = undefined; }
  const detail = errorDetail(text);
  return new ApiError(response.status, describeApiError(response.status, detail), body, detail);
}

export async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(url, { ...init, headers: headers(init) }); }
  catch { throw new ApiError(0, `No connection. Check your internet and try again. ${kept}`, undefined); }
  if (!response.ok) throw await failure(response);
  return response.json() as Promise<T>;
}

export const sendJson = <T>(url: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown) => apiRequest<T>(url, { method, body: JSON.stringify(body) });

// Downloads keep the server's filename (for example tempo-entries.csv) and surface errors like any other request.
export async function apiDownload(url: string, init?: RequestInit) {
  let response: Response;
  try { response = await fetch(url, { ...init, headers: headers(init) }); }
  catch { throw new ApiError(0, 'No connection. Check your internet and try again.', undefined); }
  if (!response.ok) throw await failure(response);
  const filename = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'tempo-export.csv';
  return { blob: await response.blob(), filename };
}

export const errorMessage = (caught: unknown, fallback: string) => caught instanceof Error && caught.message ? caught.message : fallback;
