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

const kept = 'Your unsent input is still here.';

export function describeApiError(status: number, detail = '') {
  const reason = detail ? ` ${detail.replace(/\.?$/, '.')}` : '';
  if (status === 400 || status === 422) return `Please check your input.${reason}`;
  if (status === 401) return `Your session has ended. Sign in again in another tab, then retry. ${kept}`;
  if (status === 403) return `You don't have permission to do that.${reason} ${kept}`;
  if (status === 404) return `That item could not be found.${reason}`;
  if (status === 409) return `This could not be saved because it conflicts with the latest data.${reason} Check the current data on screen, then try again. ${kept}`;
  if (status === 410) return `This link is no longer valid.${reason}`;
  if (status === 413) return 'That request is too large. Send less data at once.';
  if (status === 429) return 'Too many requests. Wait a minute, then try again.';
  if (status >= 500) return `Neander Time Tracking could not complete the request. Try again in a moment. ${kept}`;
  return `The request failed (${status}).${reason}`;
}

function headers(init?: RequestInit) {
  const result = new Headers(init?.headers);
  if (!result.has('content-type') && init?.body !== undefined) result.set('content-type', 'application/json');
  const companyId = typeof localStorage === 'undefined' ? null : localStorage.getItem(companyStorageKey);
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
  catch { throw new ApiError(0, `Neander Time Tracking could not reach the server. Check your connection and try again. ${kept}`, undefined); }
  if (!response.ok) throw await failure(response);
  return response.json() as Promise<T>;
}

export const sendJson = <T>(url: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown) => apiRequest<T>(url, { method, body: JSON.stringify(body) });

// Downloads keep the server's filename (for example tempo-entries.csv) and surface errors like any other request.
export async function apiDownload(url: string, init?: RequestInit) {
  let response: Response;
  try { response = await fetch(url, { ...init, headers: headers(init) }); }
  catch { throw new ApiError(0, 'Neander Time Tracking could not reach the server. Check your connection and try again.', undefined); }
  if (!response.ok) throw await failure(response);
  const filename = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'tempo-export.csv';
  return { blob: await response.blob(), filename };
}

export const errorMessage = (caught: unknown, fallback: string) => caught instanceof Error && caught.message ? caught.message : fallback;
