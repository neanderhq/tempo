import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { managedAuth, managedAuthConfiguration, authenticateIdentity } from './identity';

const requireRuntime = createRequire("/run/secrets/package.json");
const publisherPath = "/cloud/auth/first-publisher";
const unavailable = () => new Response('The verified Neander publisher is temporarily unavailable.', { status: 503 });

export async function publisherEmail() {
  const address = process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  const mode = process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  if (!address && !mode) {
    const helper = process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
    if (!helper || !isAbsolute(helper)) throw new Response("Publish in Neander before setting up Tempo.", { status: 503 });
    let owner: unknown;
    try { owner = await requireRuntime(helper).requestPreviewOwner(); } catch { throw unavailable(); }
    if (owner === null) throw new Response("The original publisher needs to verify their account in Neander.", { status: 409 });
    if (typeof owner !== "string" || !owner.trim()) throw unavailable();
    return owner;
  }
  const url = URL.parse(address ?? "");
  const local = mode === undefined && url?.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)
    && Boolean(managedAuthConfiguration().emulator);
  if (!url || url.pathname !== publisherPath || url.username || url.password || url.search || url.hash) throw unavailable();
  if (!local) {
    const runtime = URL.parse(process.env.NEANDER_PUBLISHED_RUNTIME_URL ?? "");
    if (mode !== "app-pass" || runtime?.protocol !== "https:" || runtime.href !== `${runtime.origin}/` ||
        url.href !== new URL(publisherPath, runtime).href) throw unavailable();
  }
  let response: Response;
  try {
    response = local
      ? await fetch(url, { method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000) })
      : await requireRuntime("./publisher.cjs").requestFirstPublisher();
  } catch { throw unavailable(); }
  if (response.status === 409) throw new Response("The original publisher needs to verify their account in Neander.", { status: 409 });
  if (!response.ok) throw unavailable();
  const body = await response.json().catch(() => null);
  if (typeof body?.email !== "string" || !body.email.trim()) throw unavailable();
  return body.email as string;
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
  if (!updated.ok) throw new Response('Request a new sign-in link to finish setting up Tempo.', { status: 401 });
  const user = { id, email, name, emailVerified: true };
  const authenticated = await authenticateIdentity(user, password);
  if (!authenticated) throw unavailable();
  return { user, authenticatedAt: authenticated.auth_time };
}
