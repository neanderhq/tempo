import { desc, eq } from 'drizzle-orm';
import { emailDeliveries, jobs } from '../../db/schema';
import { jsonOk, requireActor, requireRole, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const [jobRows, deliveries] = await Promise.all([
      db.select().from(jobs).where(eq(jobs.companyId, actor.companyId)).orderBy(desc(jobs.createdAt)).limit(200),
      db.select().from(emailDeliveries).where(eq(emailDeliveries.companyId, actor.companyId)).orderBy(desc(emailDeliveries.createdAt)).limit(200),
    ]);
    return jsonOk({ jobs: jobRows, deliveries });
  });
}
