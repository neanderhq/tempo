import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { managedAuth, managedAuthConfiguration, authenticateIdentity } from './identity';

// The platform mounts the adapters when the server starts.
const requireRuntime = createRequire('/run/secrets/package.json');
const publisherPath = '/cloud/auth/first-publisher';
const unavailable = () => new Response('The verified Neander publisher is temporarily unavailable.', { status: 503 });

async function previewOwnerEmail() {
  const helper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
  if (!helper) throw new Response('Publish or open a managed Preview in Neander before setting up Neander Time Tracking.', { status: 503 });
  if (!isAbsolute(helper)) throw unavailable();
  let owner: unknown;
  try {
    const { requestPreviewOwner } = requireRuntime(helper) as { requestPreviewOwner: () => Promise<string | null> };
    owner = await requestPreviewOwner();
  } catch {
    throw unavailable();
  }
  if (owner === null) throw new Response('Only the verified project owner can set up Neander Time Tracking in Preview.', { status: 403 });
  if (typeof owner !== 'string' || !owner.trim()) throw unavailable();
  return owner;
}

export async function publisherEmail() {
  const endpoint = process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  if (endpoint === undefined) return previewOwnerEmail();
  const url = URL.parse(endpoint);
  if (!url || url.href !== url.origin + publisherPath) throw unavailable();
  const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  let response: Response;
  try {
    if (mode === 'app-pass') {
      const runtime = URL.parse(process.env.NEANDER_PUBLISHED_RUNTIME_URL ?? '');
      if (url.protocol !== 'https:' || runtime?.href !== `${url.origin}/`) throw unavailable();
      const { requestFirstPublisher } = requireRuntime('./publisher.cjs') as {
        requestFirstPublisher: () => Promise<Response>;
      };
      response = await requestFirstPublisher();
    } else if (mode === undefined && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
      && managedAuthConfiguration().emulator) {
      response = await fetch(url, { method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    } else {
      throw unavailable();
    }
  } catch {
    throw unavailable();
  }
  if (response.status === 409) throw new Response('The original publisher needs to verify their account in Neander.', { status: 409 });
  if (!response.ok) throw unavailable();
  const result: unknown = await response.json().catch(() => { throw unavailable(); });
  if (typeof result !== 'object' || result === null || !('email' in result)
    || typeof result.email !== 'string' || !result.email.trim()) throw unavailable();
  return result.email;
}

async function identityRequest(action: string, body: Record<string, unknown>) {
  const { emulator, apiKey, tenantId } = managedAuthConfiguration();
  const base = emulator ? `http://${emulator}/identitytoolkit.googleapis.com` : 'https://identitytoolkit.googleapis.com';
  let response: Response;
  try {
    response = await fetch(`${base}/v1/accounts:${action}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, tenantId }),
      signal: AbortSignal.timeout(8000), cache: 'no-store', redirect: 'error',
    });
  } catch { throw unavailable(); }
  if (response.status >= 500) throw unavailable();
  return response;
}

export async function sendPublisherLink(email: string, origin: string) {
  if (email !== await publisherEmail()) return;
  const response = await identityRequest('sendOobCode', { email, requestType: 'EMAIL_SIGNIN',
    continueUrl: new URL('/setup', origin).href, canHandleCodeInApp: true });
  if (!response.ok) throw unavailable();
}

export async function verifyPublisherClaim(email: string, code: string) {
  if (email !== await publisherEmail()) throw new Response('Use the email address you published with in Neander.', { status: 403 });
  const signIn = await identityRequest('signInWithEmailLink', { email, oobCode: code });
  if (!signIn.ok) throw new Response('The sign-in link is invalid or expired. Request a new link.', { status: 401 });
  const { idToken } = await signIn.json();
  if (typeof idToken !== 'string') throw unavailable();
  const claims = await managedAuth().verifyIdToken(idToken, true);
  if (!claims.email_verified || claims.email?.toLowerCase() !== email || claims.firebase.tenant !== managedAuthConfiguration().tenantId) {
    throw new Response('Use the email address you published with in Neander.', { status: 403 });
  }
  return { idToken, id: claims.uid, email };
}

export async function completePublisherClaim(
  proof: Awaited<ReturnType<typeof verifyPublisherClaim>>, name: string, password: string,
) {
  const { idToken, id, email } = proof;
  const updated = await identityRequest('update', { idToken, password, returnSecureToken: true });
  if (!updated.ok) throw new Response('Request a new sign-in link to finish setting up Neander Time Tracking.', { status: 401 });
  const user = { id, email, name, emailVerified: true };
  const authenticated = await authenticateIdentity(user, password);
  if (!authenticated) throw unavailable();
  return { user, authenticatedAt: authenticated.auth_time };
}
