import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { emailDeliveries, jobs } from '../../../db/schema';
import { sendTempoEmail } from '../../../lib/email';
import { enqueueDueReminderJobs } from '../../../lib/jobs';
import { jsonOk, requireActor, requireRole, runRoute } from '../../../lib/api';
import { getDatabase } from '../../../db';

const staleAfter = 15 * 60_000;
const batchSize = 50;

async function reclaimStale(db: ReturnType<typeof getDatabase>['db'], now: Date, companyId?: string) {
  const scope = companyId ? eq(jobs.companyId, companyId) : undefined;
  await db.transaction(async (tx) => {
    await tx.update(jobs).set({ status: 'pending', lockedAt: null }).where(and(eq(jobs.status, 'running'), lte(jobs.lockedAt, new Date(now.getTime() - staleAfter)), scope));
  });
}

async function claimNext(db: ReturnType<typeof getDatabase>['db'], now: Date, companyId?: string) {
  return db.transaction(async (tx) => {
    const scope = companyId ? eq(jobs.companyId, companyId) : undefined;
    const [candidate] = await tx.select().from(jobs)
      .where(and(eq(jobs.status, 'pending'), lte(jobs.runAfter, now), scope))
      .orderBy(asc(jobs.runAfter), asc(jobs.id)).limit(1).for('update', { skipLocked: true });
    if (!candidate) return null;
    const [claimed] = await tx.update(jobs).set({ status: 'running', attempts: sql`${jobs.attempts} + 1`, lockedAt: now })
      .where(and(eq(jobs.id, candidate.id), eq(jobs.status, 'pending'))).returning();
    return claimed ?? null;
  });
}

async function processClaimed(db: ReturnType<typeof getDatabase>['db'], job: NonNullable<Awaited<ReturnType<typeof claimNext>>>) {
  try {
    const payload = job.payload as { to?: string; subject?: string; html?: string; template?: string };
    if (job.kind.startsWith('email') && payload.to && payload.subject && payload.html) {
      const [existingDelivery] = await db.select({ id: emailDeliveries.id }).from(emailDeliveries).where(eq(emailDeliveries.jobId, job.id)).limit(1);
      if (!existingDelivery) {
        const delivery = await sendTempoEmail({ to: payload.to, subject: payload.subject, html: payload.html });
        await db.transaction(async (tx) => {
          const [stillOpen] = await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.id, job.id), eq(jobs.status, 'running'))).for('update');
          if (!stillOpen) return;
          await tx.insert(emailDeliveries).values({ companyId: job.companyId, jobId: job.id, to: payload.to!, template: payload.template ?? job.kind, status: delivery.delivered ? 'delivered' : 'skipped', error: delivery.delivered ? null : delivery.reason }).onConflictDoNothing({ target: emailDeliveries.jobId });
        });
      }
    }
    await db.update(jobs).set({ status: 'succeeded', completedAt: new Date(), lockedAt: null }).where(and(eq(jobs.id, job.id), eq(jobs.status, 'running')));
    return { id: job.id, status: 'succeeded' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const retry = job.attempts < 5;
    await db.update(jobs).set({ status: retry ? 'pending' : 'failed', runAfter: new Date(Date.now() + Math.min(3_600_000, 2 ** job.attempts * 60_000)), lastError: message, lockedAt: null }).where(and(eq(jobs.id, job.id), eq(jobs.status, 'running')));
    return { id: job.id, status: retry ? 'retrying' : 'failed', error: message };
  }
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const secret = process.env.JOB_TICK_SECRET;
    const scheduler = Boolean(secret && request.headers.get('authorization') === `Bearer ${secret}`);
    let companyId: string | undefined;
    if (!scheduler) { const { actor } = await requireActor(request); requireRole(actor, ['admin']); companyId = actor.companyId; }
    const { db } = getDatabase(); const now = new Date();
    await enqueueDueReminderJobs(db, now, companyId); await reclaimStale(db, now, companyId);
    const results = [];
    for (let index = 0; index < batchSize; index += 1) {
      const job = await claimNext(db, now, companyId);
      if (!job) break;
      results.push(await processClaimed(db, job));
    }
    return jsonOk({ processed: results.length, results });
  });
}
