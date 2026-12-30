import { eq } from 'drizzle-orm';
import type { Database } from '../db';
import { companies, companyLogos } from '../db/schema';

/** Where a saved logo is served. The address is the picture's fingerprint, so it changes with the picture. */
export const logoAddress = (sha256: string | null | undefined) => sha256 ? `/api/logo/${sha256}` : null;

export async function companyLogo(db: Pick<Database, 'select'>, companyId: string) {
  const [row] = await db.select({ sha256: companyLogos.sha256 }).from(companyLogos).where(eq(companyLogos.companyId, companyId)).limit(1);
  return logoAddress(row?.sha256);
}

/** Before anybody is signed in, a company is only named when it is the only one here and has a logo of its own. */
export async function soleCompanyBrand(db: Pick<Database, 'select'>) {
  const rows = await db.select({ id: companies.id, name: companies.name, sha256: companyLogos.sha256 }).from(companies)
    .leftJoin(companyLogos, eq(companyLogos.companyId, companies.id)).limit(2);
  return rows.length === 1 && rows[0].sha256 ? { name: rows[0].name, logo: logoAddress(rows[0].sha256)! } : null;
}
