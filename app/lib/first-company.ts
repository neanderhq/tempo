import { ne } from 'drizzle-orm';
import type { Database } from '../db';
import { companies } from '../db/schema';

// The published Northstar Studio sample is separate from the first real company.
const sampleCompany = '0d95b290-b40a-4e55-8545-72406b173dec';

export async function setupIsOpen(database: Pick<Database, 'select'>) {
  const [company] = await database.select({ id: companies.id }).from(companies).where(ne(companies.id, sampleCompany)).limit(1);
  return !company;
}
