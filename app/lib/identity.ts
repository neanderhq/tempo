import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { createTenantPasswordUser, TenantEnrollmentError } from './tenant-password-user';

function config() {
  const projectId = process.env.NEANDER_AUTH_PROJECT_ID;
  const tenantId = process.env.NEANDER_AUTH_TENANT_ID;
  const apiKey = process.env.NEANDER_AUTH_API_KEY;
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!projectId || !tenantId || !apiKey) throw new Response('Managed sign-in is unavailable.', { status: 503 });
  if (emulator && (!projectId.startsWith('demo-tempo-') || apiKey !== 'tempo-fixture-key'
      || !/^(127\.0\.0\.1|host\.docker\.internal):\d+$/.test(emulator))) {
    throw new Response('Invalid identity test configuration.', { status: 503 });
  }
  return { projectId, tenantId, apiKey, emulator };
}

export function managedAuth() {
  const { projectId, tenantId } = config();
  const name = 'tempo-managed-identity';
  const app = getApps().find((item) => item.name === name) ?? initializeApp({ projectId, credential: applicationDefault() }, name);
  return getAuth(app).tenantManager().authForTenant(tenantId);
}

function errorCode(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
}

export async function managedUser(uid: string) {
  try {
    return await managedAuth().getUser(uid);
  } catch (error) {
    if (errorCode(error) === 'auth/user-not-found') return null;
    throw error;
  }
}

type Identity = { id: string; email: string; name: string };

export async function authenticateIdentity(identity: Identity, password: string) {
  const { tenantId, apiKey, emulator } = config();
  const hostname = 'identitytoolkit.googleapis.com';
  const base = emulator ? `http://${emulator}/${hostname}` : `https://${hostname}`;
  const response = await fetch(`${base}/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: identity.email, password, tenantId, returnSecureToken: true }),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok) {
    const code = result.error?.message;
    if (['EMAIL_NOT_FOUND', 'INVALID_PASSWORD', 'INVALID_LOGIN_CREDENTIALS', 'USER_DISABLED'].includes(code)) return null;
    if (code === 'TOO_MANY_ATTEMPTS_TRY_LATER' || response.status === 429) {
      throw new Response('Too many requests. Try again in a minute.', { status: 429 });
    }
    throw new Response('Managed sign-in is unavailable.', { status: 503 });
  }
  const token = await managedAuth().verifyIdToken(result.idToken, true);
  return token.uid === identity.id && token.email?.toLowerCase() === identity.email ? token : null;
}

export async function enrollIdentity(identity: Identity, password: string) {
  const user = { uid: identity.id, email: identity.email, displayName: identity.name, password };
  if (!config().emulator) {
    const credential = applicationDefault();
    try {
      await createTenantPasswordUser(user, async () => (await credential.getAccessToken()).access_token);
    } catch (error) {
      if (error instanceof TenantEnrollmentError) {
        // A lost response or duplicate can only reuse the expected tenant user.
        if (await authenticateIdentity(identity, password)) return;
        if (error.code === 'rejected') {
          throw new Response('That email already has an account. Sign in to continue.', { status: 409 });
        }
      }
      throw new Response('Managed sign-in is unavailable.', { status: 503 });
    }
    return;
  }

  try {
    await managedAuth().createUser(user);
  } catch (error) {
    if (!['auth/uid-already-exists', 'auth/email-already-exists'].includes(String(errorCode(error)))) throw error;
    // The same enrollment may have committed remotely before its local transaction finished.
    if (!await authenticateIdentity(identity, password)) throw new Response('That email already has an account. Sign in to continue.', { status: 409 });
  }
}
