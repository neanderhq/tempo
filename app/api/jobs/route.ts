import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import { deliveryAttempts, deliveryJobs, deliveryStatuses } from '../../db/schema';
import { jsonError, jsonOk, pagination, readJson, requireActor, requireRole, runRoute } from '../../lib/api';
import { canReissueDelivery, canRetryDelivery, retryDelivery, unseal } from '../../lib/jobs';

function recipient(payload: string) {
  try { return unseal(payload).to; } catch { return null; }
}

function presentation({ payload, managedRequest, ...job }: typeof deliveryJobs.$inferSelect, history: (typeof deliveryAttempts.$inferSelect)[] = []) {
  return {
    ...job, to: recipient(payload), history,
    retryable: canRetryDelivery({ status: job.status, managedRequest }),
    reissuable: canReissueDelivery({ kind: job.kind, status: job.status, managedRequest }) && !history.some((attempt) => attempt.status === 'reissued'),
  };
}

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const { page, pageSize, offset } = pagination(request, { pageSize: 25, maxPageSize: 100 });
    const status = new URL(request.url).searchParams.get('status');
    if (status && !(deliveryStatuses as readonly string[]).includes(status)) return jsonError('Unknown delivery status.');
    const scope = and(eq(deliveryJobs.companyId, actor.companyId), status ? eq(deliveryJobs.status, status) : undefined);
    const [rows, [{ total }]] = await Promise.all([
      db.select().from(deliveryJobs).where(scope).orderBy(desc(deliveryJobs.createdAt), asc(deliveryJobs.id)).limit(pageSize).offset(offset),
      db.select({ total: count() }).from(deliveryJobs).where(scope),
    ]);
    const attempts = rows.length ? await db.select().from(deliveryAttempts).where(and(eq(deliveryAttempts.companyId, actor.companyId), inArray(deliveryAttempts.jobId, rows.map((row) => row.id)))).orderBy(asc(deliveryAttempts.createdAt), asc(deliveryAttempts.id)) : [];
    const items = rows.map((job) => presentation(job, attempts.filter((attempt) => attempt.jobId === job.id)));
    return jsonOk({ items, page, pageSize, total });
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const body = await readJson<{ id?: string; action?: string }>(request);
    if (!body.id) return jsonError('Delivery id is required.');
    const action = body.action ?? 'retry';
    if (action !== 'retry' && action !== 'reissue') return jsonError('Unknown delivery action.');
    const result = await retryDelivery(db, actor.companyId, actor.memberId, body.id, action);
    if (!result) return jsonError('Delivery not found.', 404);
    if (result.rateLimited) return jsonError('Too many invitations. Try again in a minute.', 429);
    if (!result.retried) return jsonError(action === 'reissue' ? 'This email can no longer be sent again.' : `A ${result.job.status} delivery cannot be retried.`, 409);
    return jsonOk(presentation(result.job));
  });
}
