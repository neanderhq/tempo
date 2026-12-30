import { and, eq, ne } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { companies, companyLogos, members, timesheets } from '../../db/schema';
import { logoAddress } from '../../lib/logo';
import { cleanName } from '../../lib/names';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';
import { audit } from '../../lib/timesheet';
import { isValidTimezone } from '../../lib/validation';

const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
type Reach = Awaited<ReturnType<typeof requireActor>>;

/** The browser sends the logo as a small PNG it has drawn itself. Anything else is refused. */
async function saveLogo(db: Reach['db'], actor: Reach['actor'], logo: string | null) {
  if (logo === null) {
    await db.transaction(async (tx) => {
      const gone = await tx.delete(companyLogos).where(eq(companyLogos.companyId, actor.companyId)).returning({ companyId: companyLogos.companyId });
      if (gone.length) await audit(tx, actor.companyId, actor.memberId, 'logo_removed', actor.companyId, {});
    });
    return jsonOk({ logo: null });
  }
  const bytes = typeof logo === 'string' ? Buffer.from(logo, 'base64') : Buffer.alloc(0);
  if (bytes.length > 131_072) return jsonError('This picture is too large. Choose a simpler one.', 413);
  if (bytes.length < 60 || !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return jsonError('This file could not be opened as a picture. Choose a PNG or JPEG file.');
  const values = { image: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'), updatedAt: new Date() };
  await db.transaction(async (tx) => {
    await tx.insert(companyLogos).values({ companyId: actor.companyId, ...values }).onConflictDoUpdate({ target: companyLogos.companyId, set: values });
    await audit(tx, actor.companyId, actor.memberId, 'logo_saved', actor.companyId, {});
  });
  return jsonOk({ logo: logoAddress(values.sha256) });
}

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
    const body = await readJson<{ name?: string; timezone?: string; weekStart?: number; cutoffLockDate?: string | null; fallbackApproverId?: string | null; reminderSubmitWeekday?: number; reminderSubmitHour?: number; reminderSubmitMinute?: number; reminderReviewWeekday?: number; reminderReviewHour?: number; reminderReviewMinute?: number; reminderSubmitEnabled?: boolean; reminderReviewEnabled?: boolean; logo?: string | null }>(request, 400_000);
    if (body.logo !== undefined && Object.keys(body).length === 1) return saveLogo(db, actor, body.logo);
    const values: Partial<typeof companies.$inferInsert> = {};
    if (body.name !== undefined) values.name = cleanName(body.name, 'company');
    for (const key of ['reminderSubmitEnabled', 'reminderReviewEnabled'] as const) if (body[key] !== undefined) { if (typeof body[key] !== 'boolean') return jsonError('Switch the reminder on or off.'); values[key] = body[key]; }
    if (body.timezone !== undefined) { if (!isValidTimezone(body.timezone)) return new Response('Choose a time zone from the list, for example Europe/Rome.', { status: 400 }); values.timezone = body.timezone; }
    if (body.weekStart !== undefined) { if (!Number.isInteger(body.weekStart) || body.weekStart < 0 || body.weekStart > 6) return new Response('Choose the day a week starts on.', { status: 400 }); values.weekStart = body.weekStart; }
    for (const [key, max] of [['reminderSubmitWeekday', 6], ['reminderReviewWeekday', 6], ['reminderSubmitHour', 23], ['reminderReviewHour', 23], ['reminderSubmitMinute', 59], ['reminderReviewMinute', 59]] as const) {
      const value = body[key];
      if (value !== undefined) { if (!Number.isInteger(value) || value < 0 || value > max) return new Response('Choose a day and a time for the reminder.', { status: 400 }); (values as Record<string, unknown>)[key] = value; }
    }
    if (body.cutoffLockDate !== undefined) {
      if (body.cutoffLockDate !== null && !isDay(body.cutoffLockDate)) return jsonError('Choose the last day that should be locked.');
      values.cutoffLockDate = body.cutoffLockDate;
    }
    if (body.fallbackApproverId !== undefined) {
      if (body.fallbackApproverId) {
        const [approver] = await db.select({ id: members.id }).from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, body.fallbackApproverId), eq(members.active, true))).limit(1);
        if (!approver) return new Response('Choose an active person of this company.', { status: 400 });
      }
      values.fallbackApproverId = body.fallbackApproverId;
    }
    return db.transaction(async (tx) => {
      const [current] = await tx.select().from(companies).where(eq(companies.id, actor.companyId)).for('update');
      if (values.weekStart !== undefined && values.weekStart !== current.weekStart) {
        const [existing] = await tx.select({ id: timesheets.id }).from(timesheets).where(and(eq(timesheets.companyId, actor.companyId), ne(timesheets.state, 'draft'))).limit(1);
        if (existing) return jsonError('The first day of the week can only change while no week has been submitted yet.', 409);
      }
      if (!Object.keys(values).length) return jsonOk(current);
      const [company] = await tx.update(companies).set(values).where(eq(companies.id, actor.companyId)).returning();
      const settings = Object.keys(values).filter((key) => key !== 'cutoffLockDate' && current[key as keyof typeof current] !== company[key as keyof typeof company]);
      if (settings.length) await audit(tx, actor.companyId, actor.memberId, 'company_changed', actor.companyId, { settings, name: company.name });
      if (body.cutoffLockDate !== undefined) await audit(tx, actor.companyId, actor.memberId, 'cutoff_lock_changed', actor.companyId, { cutoffLockDate: body.cutoffLockDate });
      return jsonOk(company);
    });
  });
}
