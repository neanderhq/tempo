import { and, asc, eq, lte, or } from 'drizzle-orm';
import { emailDeliveries, jobs } from '../../../db/schema';
import { sendTempoEmail } from '../../../lib/email';
import { enqueueDueReminderJobs } from '../../../lib/jobs';
import { jsonOk, requireActor, requireRole, runRoute } from '../../../lib/api';

export async function POST(request: Request) {
  return runRoute(async () => {
    const secret = process.env.JOB_TICK_SECRET;
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
      const { actor } = await requireActor(request); requireRole(actor, ['admin']);
    }
    const { getDatabase } = await import('../../../db');
    const { db } = getDatabase();
    const now = new Date();
    await enqueueDueReminderJobs(db, now);
    await db.update(jobs).set({ status: 'pending', lockedAt: null }).where(and(eq(jobs.status, 'running'), lte(jobs.lockedAt, new Date(now.getTime() - 15 * 60_000))));
    const due = await db.select().from(jobs).where(and(or(eq(jobs.status, 'pending'), eq(jobs.status, 'running')), lte(jobs.runAfter, now))).orderBy(asc(jobs.runAfter)).limit(50);
    const results = [];
    for (const job of due) {
      const [claimed] = await db.update(jobs).set({ status: 'running', attempts: job.attempts + 1, lockedAt: now }).where(and(eq(jobs.id, job.id), or(eq(jobs.status, 'pending'), and(eq(jobs.status, 'running'), lte(jobs.lockedAt, new Date(now.getTime() - 15 * 60_000)))))).returning();
      if (!claimed) continue;
      try {
        const payload = job.payload as { to?: string; subject?: string; html?: string; template?: string };
        if (job.kind.startsWith('email') && payload.to && payload.subject && payload.html) {
          const [existingDelivery] = await db.select({ id: emailDeliveries.id }).from(emailDeliveries).where(eq(emailDeliveries.jobId, job.id)).limit(1);
          if (existingDelivery) { await db.update(jobs).set({ status: 'succeeded', completedAt: new Date(), lockedAt: null }).where(eq(jobs.id, job.id)); continue; }
          const delivery = await sendTempoEmail({ to: payload.to, subject: payload.subject, html: payload.html });
          await db.insert(emailDeliveries).values({ companyId: job.companyId, jobId: job.id, to: payload.to, template: payload.template ?? job.kind, status: delivery.delivered ? 'delivered' : 'skipped', error: delivery.delivered ? null : delivery.reason });
        }
        await db.update(jobs).set({ status: 'succeeded', completedAt: new Date(), lockedAt: null }).where(eq(jobs.id, job.id));
        results.push({ id: job.id, status: 'succeeded' });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const retry = job.attempts < 5;
        await db.update(jobs).set({ status: retry ? 'pending' : 'failed', runAfter: new Date(Date.now() + Math.min(3_600_000, 2 ** job.attempts * 60_000)), lastError: message, lockedAt: null }).where(eq(jobs.id, job.id));
        results.push({ id: job.id, status: retry ? 'retrying' : 'failed', error: message });
      }
    }
    return jsonOk({ processed: results.length, results });
  });
}
