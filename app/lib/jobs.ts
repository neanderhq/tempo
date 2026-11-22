import { authUser, companies, jobs, members, timesheets } from '../db/schema';
import type { Database } from '../db';
import { and, eq } from 'drizzle-orm';
import { weekStartForDate } from './timesheet-calendar';
import { reviewerFor } from './timesheet';

export async function enqueueJob(db: Database, input: { companyId: string; kind: string; dedupeKey: string; payload: unknown; runAfter?: Date }) {
  const [job] = await db.insert(jobs).values({ companyId: input.companyId, kind: input.kind, dedupeKey: input.dedupeKey, payload: input.payload, runAfter: input.runAfter ?? new Date() }).onConflictDoNothing({ target: [jobs.companyId, jobs.dedupeKey] }).returning();
  return job ?? (await db.select().from(jobs).where(and(eq(jobs.companyId, input.companyId), eq(jobs.dedupeKey, input.dedupeKey))).limit(1))[0];
}

function localNow(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(values.weekday);
  return { date: `${values.year}-${values.month}-${values.day}`, weekday, hour: Number(values.hour) };
}

function localDateTimeToUtc(date: string, hour: number, timeZone: string) {
  const target = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), hour);
  let guess = new Date(target);
  for (let i = 0; i < 2; i += 1) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(guess);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const represented = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour));
    guess = new Date(target + (target - represented));
  }
  return guess;
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10);
}

export function reminderDueAt(weekStartDate: string, weekStart: number, weekday: number, hour: number, timeZone: string) {
  return localDateTimeToUtc(addDays(weekStartDate, (weekday - weekStart + 7) % 7), hour, timeZone);
}

export async function enqueueDueReminderJobs(db: Database, now = new Date(), companyId?: string) {
  const companyRows = await db.select().from(companies).where(companyId ? eq(companies.id, companyId) : undefined);
  let enqueued = 0;
  for (const company of companyRows) {
    const local = localNow(now, company.timezone);
    const week = weekStartForDate(local.date, company.weekStart);
    const dueSubmitAt = reminderDueAt(week, company.weekStart, company.reminderSubmitWeekday, company.reminderSubmitHour, company.timezone);
    const dueReviewAt = reminderDueAt(week, company.weekStart, company.reminderReviewWeekday, company.reminderReviewHour, company.timezone);
    const submitDue = now >= dueSubmitAt;
    if (!submitDue && now < dueReviewAt) {
      const waiting = await db.select({ sheet: timesheets }).from(timesheets).where(and(eq(timesheets.companyId, company.id), eq(timesheets.state, 'submitted'))).limit(1);
      if (!waiting.length) continue;
    }
    const people = await db.select({ member: members, user: authUser }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, company.id), eq(members.active, true)));
    if (submitDue && now >= dueSubmitAt) {
      for (const person of people) {
        const [sheet] = await db.select().from(timesheets).where(and(eq(timesheets.companyId, company.id), eq(timesheets.memberId, person.member.id), eq(timesheets.weekStartDate, week))).limit(1);
        if (sheet?.submittedAt && sheet.submittedAt <= dueSubmitAt) continue;
        const job = await enqueueJob(db, { companyId: company.id, kind: 'email.timesheet_due', dedupeKey: `timesheet_due:${person.member.id}:${week}`, runAfter: now, payload: { to: person.user.email, template: 'timesheet_due', subject: 'Tempo timesheet due', html: `<p>Your Tempo timesheet for the week of ${week} is due.</p>` } });
        if (job?.createdAt && job.createdAt.getTime() >= now.getTime() - 1000) enqueued += 1;
      }
    }
    {
      const waiting = await db.select({ sheet: timesheets, member: members }).from(timesheets).innerJoin(members, and(eq(members.companyId, company.id), eq(members.id, timesheets.memberId))).where(and(eq(timesheets.companyId, company.id), eq(timesheets.state, 'submitted')));
      for (const row of waiting) {
        const rowDueAt = reminderDueAt(row.sheet.weekStartDate, company.weekStart, company.reminderReviewWeekday, company.reminderReviewHour, company.timezone);
        if (now < rowDueAt) continue;
        const reviewer = await reviewerFor(db, company.id, row.member.id); if (!reviewer) continue;
        const [user] = await db.select().from(authUser).where(eq(authUser.id, reviewer.userId)).limit(1); if (!user) continue;
        await enqueueJob(db, { companyId: company.id, kind: 'email.review_due', dedupeKey: `review_due:${reviewer.id}:${row.sheet.id}:${week}`, runAfter: now, payload: { to: user.email, template: 'review_due', subject: 'Tempo review due', html: `<p>A Tempo timesheet for the week of ${week} is waiting for your review.</p>` } });
        enqueued += 1;
      }
    }
  }
  return enqueued;
}
