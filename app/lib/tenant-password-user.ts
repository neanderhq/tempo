import { randomBytes, scrypt } from 'node:crypto';

const cost = 2 ** 17;
const blockSize = 8;
const parallelization = 1;
const keyLength = 32;
let hashing = false;

type PasswordUser = {
  uid: string;
  email: string;
  password: string;
  displayName?: string;
  emailVerified?: boolean;
};

export class TenantEnrollmentError extends Error {
  readonly code: 'rejected' | 'unavailable';

  constructor(code: 'rejected' | 'unavailable') {
    super(code === 'rejected' ? 'The tenant did not create the user.' : 'Tenant enrollment is unavailable.');
    this.code = code;
  }
}

/** Server only. The caller owns signup authorization and proof of any existing account. */
export async function createTenantPasswordUser(
  { uid, email, password, displayName, emailVerified = false }: PasswordUser,
  getAccessToken: () => Promise<string | null | undefined>,
): Promise<{ uid: string }> {
  const project = process.env.NEANDER_AUTH_PROJECT_ID;
  const tenant = process.env.NEANDER_AUTH_TENANT_ID;
  if (!project || !tenant || !/^[a-z0-9-]+$/.test(project) || !/^[A-Za-z0-9_-]+$/.test(tenant)) {
    throw new TenantEnrollmentError('unavailable');
  }
  if (!uid || uid.length > 128 || password.length < 6 || password.length > 4096) {
    throw new TypeError('Invalid tenant user ID or password length.');
  }
  if (hashing) throw new TenantEnrollmentError('unavailable');
  const passwordSalt = randomBytes(16);
  hashing = true;
  let hash: Buffer;
  try {
    // One concurrent standard scrypt hash bounds the worker's memory use.
    hash = await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, passwordSalt, keyLength, {
        N: cost, r: blockSize, p: parallelization, maxmem: 256 * 1024 * 1024,
      }, (error, key) => error ? reject(error) : resolve(key));
    });
  } finally {
    hashing = false;
  }

  let result: { error?: unknown };
  try {
    const token = await getAccessToken();
    if (!token) throw new TenantEnrollmentError('unavailable');
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${project}/tenants/${tenant}/accounts:batchCreate`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          hashAlgorithm: 'STANDARD_SCRYPT',
          cpuMemCost: cost,
          blockSize,
          parallelization,
          dkLen: keyLength,
          sanityCheck: true,
          allowOverwrite: false,
          users: [{
            localId: uid, email, displayName, emailVerified,
            passwordHash: hash.toString('base64'), salt: passwordSalt.toString('base64'),
          }],
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!response.ok) throw new TenantEnrollmentError('unavailable');
    result = await response.json();
  } catch {
    // Provider bodies and transport errors can carry account information.
    throw new TenantEnrollmentError('unavailable');
  }

  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new TenantEnrollmentError('unavailable');
  }
  if (result.error !== undefined) {
    if (!Array.isArray(result.error)) throw new TenantEnrollmentError('unavailable');
    // Identity Platform returns per-user failures in an HTTP 200 response.
    if (result.error.length) throw new TenantEnrollmentError('rejected');
  }
  return { uid };
}
