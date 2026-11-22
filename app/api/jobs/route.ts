import { asc, count, desc, eq } from 'drizzle-orm';
import { emailDeliveries, jobs } from '../../db/schema';
import { jsonOk, pagination, requireActor, requireRole, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const { page, pageSize, offset } = pagination(request, { pageSize: 50, maxPageSize: 100 });
    const [jobRows, deliveries, [{ jobTotal }], [{ deliveryTotal }]] = await Promise.all([
      db.select().from(jobs).where(eq(jobs.companyId, actor.companyId)).orderBy(desc(jobs.createdAt), asc(jobs.id)).limit(pageSize).offset(offset),
      db.select().from(emailDeliveries).where(eq(emailDeliveries.companyId, actor.companyId)).orderBy(desc(emailDeliveries.createdAt), asc(emailDeliveries.id)).limit(pageSize).offset(offset),
      db.select({ jobTotal: count() }).from(jobs).where(eq(jobs.companyId, actor.companyId)),
      db.select({ deliveryTotal: count() }).from(emailDeliveries).where(eq(emailDeliveries.companyId, actor.companyId)),
    ]);
    return jsonOk({ jobs: jobRows, deliveries, page, pageSize, totals: { jobs: jobTotal, deliveries: deliveryTotal } });
  });
}
