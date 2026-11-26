import { desc, eq } from 'drizzle-orm';
import { auditEvents } from '../../db/schema';
import { jsonOk, requireActor, requireRole, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    const url = new URL(request.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 100), 1), 500);
    return jsonOk(await db.select().from(auditEvents).where(eq(auditEvents.companyId, actor.companyId)).orderBy(desc(auditEvents.createdAt)).limit(limit));
  });
}
