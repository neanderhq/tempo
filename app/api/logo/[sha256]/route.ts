import { eq } from 'drizzle-orm';
import { getDatabase } from '../../../db';
import { companyLogos } from '../../../db/schema';
import { runRoute } from '../../../lib/api';

/** A company's logo by its fingerprint. Emails and the sign-in page show it too, so it needs no session; nobody can guess the address. */
export async function GET(_request: Request, { params }: { params: Promise<{ sha256: string }> }) {
  return runRoute(async () => {
    const { sha256 } = await params;
    if (!/^[a-f0-9]{64}$/.test(sha256)) return new Response('Not found', { status: 404 });
    const [row] = await getDatabase().db.select({ image: companyLogos.image }).from(companyLogos).where(eq(companyLogos.sha256, sha256)).limit(1);
    if (!row) return new Response('Not found', { status: 404 });
    return new Response(new Uint8Array(Buffer.from(row.image, 'base64')), { headers: {
      'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'",
    } });
  });
}
