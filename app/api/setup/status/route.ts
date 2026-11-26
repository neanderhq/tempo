import { getDatabase } from '../../../db';
import { companies } from '../../../db/schema';
import { jsonOk, runRoute } from '../../../lib/api';

export function GET() {
  return runRoute(async () => {
    const { db } = getDatabase();
    const [company] = await db.select({ id: companies.id }).from(companies).limit(1);
    return jsonOk({ setupOpen: !company });
  });
}
