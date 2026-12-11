import { getDatabase } from '../../../db';
import { jsonOk, runRoute } from '../../../lib/api';
import { setupIsOpen } from '../../../lib/first-company';

export function GET() {
  return runRoute(async () => {
    const { db } = getDatabase();
    return jsonOk({ setupOpen: await setupIsOpen(db) });
  });
}
