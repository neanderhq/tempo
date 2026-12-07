import { and, eq, ne } from 'drizzle-orm';
import { companies, members, timesheets } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';
import { audit } from '../../lib/timesheet';
import { isValidTimezone } from '../../lib/validation';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    return jsonOk(company);
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    const body = await readJson<{ name?: string; timezone?: string; weekStart?: number; cutoffLockDate?: string | null; fallbackApproverId?: string | null; reminderSubmitWeekday?: number; reminderSubmitHour?: number; reminderSubmitMinute?: number; reminderReviewWeekday?: number; reminderReviewHour?: number; reminderReviewMinute?: number }>(request);
    const values: Partial<typeof companies.$inferInsert> = {};
    if (body.name !== undefined) values.name = body.name.trim();
    if (body.timezone !== undefined) { if (!isValidTimezone(body.timezone)) return new Response('Invalid timezone', { status: 400 }); values.timezone = body.timezone; }
    if (body.weekStart !== undefined) { if (!Number.isInteger(body.weekStart) || body.weekStart < 0 || body.weekStart > 6) return new Response('Invalid week start', { status: 400 }); values.weekStart = body.weekStart; }
    for (const [key, max] of [['reminderSubmitWeekday', 6], ['reminderReviewWeekday', 6], ['reminderSubmitHour', 23], ['reminderReviewHour', 23], ['reminderSubmitMinute', 59], ['reminderReviewMinute', 59]] as const) {
      const value = body[key];
      if (value !== undefined) { if (!Number.isInteger(value) || value < 0 || value > max) return new Response(`Invalid ${key}`, { status: 400 }); (values as Record<string, unknown>)[key] = value; }
    }
    if (body.cutoffLockDate !== undefined) values.cutoffLockDate = body.cutoffLockDate;
    if (body.fallbackApproverId !== undefined) {
      if (body.fallbackApproverId) {
        const [approver] = await db.select({ id: members.id }).from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, body.fallbackApproverId), eq(members.active, true))).limit(1);
        if (!approver) return new Response('Fallback approver must be an active member of this company.', { status: 400 });
      }
      values.fallbackApproverId = body.fallbackApproverId;
    }
    return db.transaction(async (tx) => {
      const [current] = await tx.select().from(companies).where(eq(companies.id, actor.companyId)).for('update');
      if (values.weekStart !== undefined && values.weekStart !== current.weekStart) {
        const [existing] = await tx.select({ id: timesheets.id }).from(timesheets).where(and(eq(timesheets.companyId, actor.companyId), ne(timesheets.state, 'draft'))).limit(1);
        if (existing) return jsonError('Week start cannot change while a non-draft timesheet exists.', 409);
      }
      const [company] = await tx.update(companies).set(values).where(eq(companies.id, actor.companyId)).returning();
      if (body.cutoffLockDate !== undefined) await audit(tx, actor.companyId, actor.memberId, 'cutoff_lock_changed', actor.companyId, { cutoffLockDate: body.cutoffLockDate });
      return jsonOk(company);
    });
  });
}
