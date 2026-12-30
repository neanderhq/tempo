import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { authUser, companies, companyInvitations, companyLogos, deliveryAttempts, deliveryJobs, members, timeEntries, timesheets } from '../db/schema';
import { getDatabase, type Database } from '../db';
import { authSecret } from './auth-secret';
import { mailConfigured, managedEmail, type ManagedReceipt } from './email';
import { renderEmail } from './email-template';
import { isSupportedWeekDate, weekStartForDate } from './timesheet-calendar';
import { audit, reviewerFor, type Tx } from './timesheet';
import { reminderDay, weekLabel } from './display';
import { logoAddress } from './logo';
import { isValidTimezone } from './validation';

export function canRetryDelivery(job: { status: string; managedRequest: string | null }) {
  return !job.managedRequest && (job.status === 'failed' || job.status === 'not_configured');
}

export function canReissueDelivery(job: { kind: string; status: string; managedRequest: string | null }) {
  return Boolean(job.managedRequest) && job.kind !== 'password_reset' && (job.status === 'rejected' || job.status === 'expired');
}

export type MailPayload = {
  to: string;
  subject: string;
  text: string;
  link?: string | null;
  invitationId?: string;
  memberId?: string;
  weekStartDate?: string;
  timesheetId?: string;
  revision?: number;
};

type StoredMailPayload = MailPayload & { templateVersion?: 2 | 3 };

// Payloads carry private links (invitation and reset tokens), so they are encrypted at rest.
function sealKey() {
  const secret = authSecret();
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required before Neander Time Tracking can queue email.');
  return createHash('sha256').update(secret).digest();
}

export function seal(value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealKey(), iv);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64')}`;
}

export function unseal<T = MailPayload>(value: string): T {
  if (!value.startsWith('v1.')) throw new Error('Unsupported queued payload format');
  const bytes = Buffer.from(value.slice(3), 'base64');
  const decipher = createDecipheriv('aes-256-gcm', sealKey(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()) as T;
}

export function appOrigin() {
  return (process.env.APP_ORIGIN ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').replace(/\/$/, '');
}

export async function canAdmitInvitation(tx: Tx, companyId: string) {
  // The normal worker handles up to 20 jobs per minute. One company can admit half that many invitations.
  const limit = 10;
  // Serialize admission and insertion for this company. Count against the clock after acquiring the lock.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('tempo-invitation-admission'), hashtext(${companyId}))`);
  const recent = await tx.select({ id: deliveryJobs.id }).from(deliveryJobs).where(and(
    eq(deliveryJobs.companyId, companyId), eq(deliveryJobs.kind, 'invitation'),
    sql`${deliveryJobs.createdAt} > statement_timestamp() - interval '1 minute'`,
    sql`${deliveryJobs.eventKey} not like '%:restored:%'`,
  )).limit(limit);
  return recent.length < limit;
}

// Call inside the transaction that makes the business change. Returns true only when a new job
// was queued; the event key dedupes repeats.
export async function queueMail(tx: Tx | Database, input: { companyId: string | null; kind: string; eventKey: string; payload: MailPayload }) {
  const payload: StoredMailPayload = { ...input.payload, templateVersion: 3 };
  const result = await tx.insert(deliveryJobs).values({
    companyId: input.companyId, kind: input.kind, eventKey: input.eventKey, payload: seal(payload),
    // Start the admission window when the job is queued, after any lock wait.
    createdAt: input.kind === 'password_reset' || input.kind === 'invitation' ? sql`statement_timestamp()` : undefined,
  }).onConflictDoNothing({ target: deliveryJobs.eventKey });
  return (result.rowCount ?? 0) > 0;
}

/** Tells somebody that a finished week needs them again, with the reason in the reviewer's own words. */
export async function queueWeekMail(tx: Tx, kind: 'week_returned' | 'week_reopened', sheet: typeof timesheets.$inferSelect, actorId: string, reason: string) {
  if (sheet.memberId === actorId) return;
  const nameOf = (id: string) => tx.select({ name: authUser.name, email: authUser.email, active: members.active, wanted: members.notifyReturned }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, sheet.companyId), eq(members.id, id))).limit(1);
  const [[person], [actor]] = [await nameOf(sheet.memberId), await nameOf(actorId)];
  if (!person?.active || !person.wanted) return;
  const week = weekLabel(sheet.weekStartDate), by = actor?.name || 'Your reviewer';
  await queueMail(tx, { companyId: sheet.companyId, kind, eventKey: `${kind}:${sheet.id}:${sheet.version}`, payload: {
    to: person.email, subject: kind === 'week_returned' ? `Please change your week of ${week}` : `Your week of ${week} is open again`,
    text: kind === 'week_returned' ? `${by} sent back your week of ${week}: “${reason}” Please change it and submit it again.` : `${by} opened your approved week of ${week} again: “${reason}” Please check it and submit it again.`,
    link: `${appOrigin()}/?week=${sheet.weekStartDate}`, memberId: sheet.memberId, timesheetId: sheet.id, revision: sheet.revision,
  } });
}

function localNow(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(values.weekday);
  return { date: `${values.year}-${values.month}-${values.day}`, weekday, hour: Number(values.hour) };
}

function localDateTimeToUtc(date: string, hour: number, minute: number, timeZone: string) {
  const target = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), hour, minute);
  let guess = new Date(target);
  for (let i = 0; i < 2; i += 1) {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(guess);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const represented = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute));
    guess = new Date(target + (target - represented));
  }
  return guess;
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10);
}

/** When the reminder for a week is due. See reminderDay: a week is never due before it is nearly over. */
export function reminderDueAt(weekStartDate: string, weekStart: number, weekday: number, hour: number, timeZone: string, minute = 0) {
  return localDateTimeToUtc(reminderDay(weekStartDate, weekStart, weekday), hour, minute, timeZone);
}

/** The first day somebody could have worked here: the day they joined, or their first saved time when that is earlier. */
export const joinedOn = (zone: string) => sql<string | null>`to_char(least((coalesce(${members.invitedAt}, ${authUser.createdAt} at time zone 'UTC') at time zone ${zone})::date,
  (select min(${timeEntries.workDate}) from ${timeEntries} where ${timeEntries.companyId} = ${members.companyId} and ${timeEntries.memberId} = ${members.id} and ${timeEntries.deletedAt} is null)), 'YYYY-MM-DD')`;

async function reviewRecipient(db: Database | Tx, companyId: string, memberId: string) {
  const reviewer = await reviewerFor(db, companyId, memberId);
  if (!reviewer) return null;
  // Nobody is reminded of their own week, and an email somebody turned off is not sent.
  if (reviewer.id === memberId || !reviewer.notifyReview) return null;
  const [user] = await db.select({ email: authUser.email }).from(authUser).where(eq(authUser.id, reviewer.userId)).limit(1);
  return user?.email ?? null;
}

// Queues submission-due and review-due reminders that have reached their due time.
export async function enqueueDueReminders(tx: Tx, now = new Date()) {
  let queued = 0;
  for (const company of await tx.select().from(companies)) {
    if (!isValidTimezone(company.timezone)) continue;
    const thisWeek = weekStartForDate(localNow(now, company.timezone).date, company.weekStart);
    // A week can fall due in itself or in the days after it. Anything older than a week is left alone.
    for (const week of company.reminderSubmitEnabled ? [addDays(thisWeek, -7), thisWeek] : []) {
      const dueSubmitAt = reminderDueAt(week, company.weekStart, company.reminderSubmitWeekday, company.reminderSubmitHour, company.timezone, company.reminderSubmitMinute);
      if (now < dueSubmitAt || now.getTime() - dueSubmitAt.getTime() > 7 * 86_400_000) continue;
      const people = await tx.select({ member: members, email: authUser.email, joined: joinedOn(company.timezone) }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, company.id), eq(members.active, true), eq(members.notifyDue, true)));
      for (const person of people) {
        if (person.joined && person.joined > addDays(week, 6)) continue;
        const [sheet] = await tx.select().from(timesheets).where(and(eq(timesheets.companyId, company.id), eq(timesheets.memberId, person.member.id), eq(timesheets.weekStartDate, week))).limit(1);
        if (sheet && (sheet.state === 'submitted' || sheet.state === 'approved' || (sheet.submittedAt && sheet.submittedAt <= dueSubmitAt))) continue;
        if (await queueMail(tx, { companyId: company.id, kind: 'submission_due', eventKey: `reminder:member:${person.member.id}:submission_due:${week}`, payload: { to: person.email, subject: 'Your Neander Time Tracking timesheet is due', text: `Your timesheet for the week of ${weekLabel(week)} is due. Please check your time and submit it.`, link: `${appOrigin()}/?week=${week}`, memberId: person.member.id, weekStartDate: week } })) queued += 1;
      }
    }
    if (!company.reminderReviewEnabled) continue;
    const waiting = await tx.select().from(timesheets).where(and(eq(timesheets.companyId, company.id), eq(timesheets.state, 'submitted')));
    for (const sheet of waiting) {
      if (!isSupportedWeekDate(sheet.weekStartDate, company.weekStart)) continue;
      const dueReviewAt = reminderDueAt(sheet.weekStartDate, company.weekStart, company.reminderReviewWeekday, company.reminderReviewHour, company.timezone, company.reminderReviewMinute);
      // A week handed in late leaves the reviewer a day before the email comes.
      if (now.getTime() < Math.max(dueReviewAt.getTime(), (sheet.submittedAt?.getTime() ?? 0) + (sheet.submittedAt && sheet.submittedAt > new Date(dueReviewAt.getTime() - 86_400_000) ? 86_400_000 : 0))) continue;
      const recipient = await reviewRecipient(tx, company.id, sheet.memberId);
      if (recipient === null) continue;
      const revision = sheet.submittedRevision ?? sheet.revision;
      const legacyKey = `reminder:timesheet:${sheet.id}:review_due:${revision}`;
      const [legacy] = await tx.select({ status: deliveryJobs.status, payload: deliveryJobs.payload }).from(deliveryJobs).where(eq(deliveryJobs.eventKey, legacyKey)).limit(1);
      if (legacy && legacy.status !== 'cancelled') {
        // An existing job still covers its original recipient. If its recipient is unknown,
        // keep that reservation to avoid duplicating a send.
        try {
          if (unseal(legacy.payload).to === recipient) continue;
        } catch {
          continue;
        }
      }

      const eventKey = `${legacyKey}:${createHash('sha256').update(recipient).digest('hex')}`;
      if (await queueMail(tx, { companyId: company.id, kind: 'review_due', eventKey, payload: { to: recipient, subject: 'A Neander Time Tracking timesheet is waiting for review', text: `A timesheet for the week of ${weekLabel(sheet.weekStartDate)} is waiting for your review.`, link: `${appOrigin()}/approvals`, timesheetId: sheet.id, revision } })) {
        queued += 1;
        continue;
      }

      // The same recipient can become eligible again after an unsent reminder was cancelled.
      const [requeued] = await tx.update(deliveryJobs).set({ status: 'pending', nextAt: sql`now()`, lastError: null }).where(and(eq(deliveryJobs.eventKey, eventKey), eq(deliveryJobs.status, 'cancelled'), isNull(deliveryJobs.managedRequest))).returning({ id: deliveryJobs.id });
      if (requeued) queued += 1;
    }
  }
  return queued;
}

// Checked right before sending, so a reminder or invitation that no longer applies is cancelled.
async function stillWanted(db: Database | Tx, job: Pick<ClaimedJob, 'companyId' | 'kind'>, payload: MailPayload) {
  if (job.kind === 'invitation' && payload.invitationId) {
    const [invitation] = await db.select().from(companyInvitations).where(eq(companyInvitations.id, payload.invitationId)).limit(1);
    // Only the newest link is sent. An email that waited while somebody made a new one would lead nowhere.
    const token = payload.link && URL.parse(payload.link)?.pathname.split('/').at(-1);
    return Boolean(invitation && invitation.status === 'pending' && invitation.expiresAt > new Date()
      && token && createHash('sha256').update(token).digest('hex') === invitation.tokenHash);
  }
  if (job.kind === 'submission_due' && job.companyId && payload.memberId && payload.weekStartDate) {
    const [member] = await db.select({ active: members.active, wanted: members.notifyDue, on: companies.reminderSubmitEnabled }).from(members).innerJoin(companies, eq(companies.id, members.companyId)).where(and(eq(members.companyId, job.companyId), eq(members.id, payload.memberId))).limit(1);
    if (!member?.active || !member.wanted || !member.on) return false;
    const [sheet] = await db.select({ state: timesheets.state }).from(timesheets).where(and(eq(timesheets.companyId, job.companyId), eq(timesheets.memberId, payload.memberId), eq(timesheets.weekStartDate, payload.weekStartDate))).limit(1);
    return !sheet || (sheet.state !== 'submitted' && sheet.state !== 'approved');
  }
  if (job.kind === 'week_returned' || job.kind === 'week_reopened') {
    if (!job.companyId || !payload.timesheetId) return false;
    const [sheet] = await db.select({ state: timesheets.state, revision: timesheets.revision, active: members.active, wanted: members.notifyReturned }).from(timesheets).innerJoin(members, eq(members.id, timesheets.memberId))
      .where(and(eq(timesheets.companyId, job.companyId), eq(timesheets.id, payload.timesheetId))).limit(1);
    return Boolean(sheet?.active && sheet.wanted && sheet.revision === payload.revision && sheet.state === (job.kind === 'week_returned' ? 'changes_requested' : 'draft'));
  }
  if (job.kind === 'review_due') {
    if (!job.companyId || !payload.timesheetId) return false;
    const [sheet] = await db.select().from(timesheets).where(and(eq(timesheets.companyId, job.companyId), eq(timesheets.id, payload.timesheetId))).limit(1);
    const [company] = await db.select({ on: companies.reminderReviewEnabled }).from(companies).where(eq(companies.id, job.companyId)).limit(1);
    if (!company?.on || !sheet || sheet.state !== 'submitted' || (sheet.submittedRevision ?? sheet.revision) !== payload.revision) return false;
    return await reviewRecipient(db, job.companyId, sheet.memberId) === payload.to;
  }
  return true;
}

type ClaimedJob = {
  id: string;
  companyId: string | null;
  kind: string;
  payload: string;
  managedRequest: string | null;
  attempts: number;
  previousStatus: string;
  leaseUntil: string;
};
type ManagedRequest = { body: string; receiptKnown: boolean };
type Outcome = {
  status: 'queued' | 'provider_accepted' | 'rejected' | 'expired' | 'uncertain' | 'failed' | 'not_configured' | 'qa_blocked' | 'cancelled';
  detail: string;
  providerId?: string;
  pollSeconds?: number;
  receiptKnown?: boolean;
  posted?: boolean;
};

async function claimNext(db: Database, recoveryOnly = false): Promise<ClaimedJob | null> {
  // Persist the lease before doing any work. Only managed requests resume after an expired lease.
  const { rows } = await db.execute<ClaimedJob>(sql`
    with candidate as (
      select id, status from delivery_jobs
      where next_at <= now() and (
        status = 'pending' or (managed_request is not null and status in ('processing', 'queued', 'uncertain'))
      ) ${recoveryOnly ? sql`and kind = 'password_reset'` : sql``}
      order by next_at, id limit 1 for update skip locked
    )
    update delivery_jobs as job set status = 'processing', next_at = now() + interval '10 minutes'
    from candidate where job.id = candidate.id
    returning job.id, job.company_id as "companyId", job.kind, job.payload,
      job.managed_request as "managedRequest", job.attempts,
      candidate.status as "previousStatus", job.next_at::text as "leaseUntil"`);
  return rows[0] ?? null;
}

function ownsLease(job: ClaimedJob) {
  return and(eq(deliveryJobs.id, job.id), eq(deliveryJobs.status, 'processing'), sql`${deliveryJobs.nextAt} = ${job.leaseUntil}::timestamptz`);
}

async function finish(db: Database, job: ClaimedJob, outcome: Outcome) {
  await db.transaction(async (tx) => {
    const nextAt = outcome.pollSeconds ? sql`now() + ${outcome.pollSeconds} * interval '1 second'` : sql`now()`;
    const [updated] = await tx.update(deliveryJobs).set({
      status: outcome.status, attempts: job.attempts + Number(Boolean(outcome.posted)), nextAt,
      managedRequest: job.managedRequest,
      lastError: outcome.status === 'provider_accepted' ? null : outcome.detail,
      providerId: outcome.providerId ?? null,
    }).where(ownsLease(job)).returning({ id: deliveryJobs.id });
    // A receipt poll with no state change is operational work, not another send attempt.
    if (updated && (outcome.posted || outcome.status !== job.previousStatus)) {
      await tx.insert(deliveryAttempts).values({ companyId: job.companyId, jobId: job.id, status: outcome.status, detail: outcome.detail });
    }
  });
}

function receiptOutcome(receipt: ManagedReceipt): Outcome {
  switch (receipt.status) {
    case 'queued':
      return { status: 'queued', detail: 'Neander queued the email for SES.', receiptKnown: true, pollSeconds: 60 };
    case 'accepted':
      return { status: 'provider_accepted', detail: 'Accepted by SES. Inbox delivery is unconfirmed.', providerId: receipt.providerId };
    case 'rejected':
      return { status: 'rejected', detail: `SES rejected the email (${receipt.code}).` };
    case 'expired':
      return { status: 'expired', detail: 'The managed send window closed before submission.' };
    case 'uncertain':
      return {
        status: 'uncertain', detail: 'SES acceptance is unconfirmed. Neander Time Tracking will check the receipt without submitting another email.',
        receiptKnown: true,
        pollSeconds: receipt.retryAt === undefined ? 3600 : Math.min(3600, Math.max(60, receipt.retryAt - Math.floor(Date.now() / 1000))),
      };
  }
}

async function deliver(db: Database, job: ClaimedJob): Promise<Outcome> {
  const wasSaved = job.managedRequest !== null;
  let request: ManagedRequest | null;
  try { request = job.managedRequest ? unseal<ManagedRequest>(job.managedRequest) : null; }
  catch { return { status: 'uncertain', detail: 'The saved managed email request could not be decrypted.', pollSeconds: 3600 }; }

  // After a known receipt, poll it even if the original invitation or reminder no longer applies.
  let body: string | undefined;
  let reviewPayload: StoredMailPayload | undefined;
  if (!request?.receiptKnown) {
    let payload: StoredMailPayload;
    try { payload = unseal<StoredMailPayload>(job.payload); }
    catch {
      return request
        ? { status: 'uncertain', detail: 'The queued payload could not be decrypted. Check the saved receipt.', pollSeconds: 3600 }
        : { status: 'failed', detail: 'Queued payload could not be decrypted (BETTER_AUTH_SECRET changed?)' };
    }

    if (await stillWanted(db, job, payload)) {
      if (!request) {
        if (payload.to.toLowerCase().endsWith('.test')) return { status: 'qa_blocked', detail: 'Not sent: .test address' };
        if (!mailConfigured()) return { status: 'not_configured', detail: 'Neander managed email is unavailable.' };
        const [company] = job.companyId ? await db.select({ name: companies.name, logo: companyLogos.sha256 }).from(companies).leftJoin(companyLogos, eq(companyLogos.companyId, companies.id)).where(eq(companies.id, job.companyId)).limit(1) : [];
        const logo = logoAddress(company?.logo);
        const message = renderEmail({ kind: job.kind, subject: payload.subject, text: payload.text, link: payload.link, company: company?.name, logo: logo && `${appOrigin()}${logo}`, templateVersion: payload.templateVersion });
        request = { body: JSON.stringify({ to: payload.to, subject: payload.subject, text: message.text, html: message.html }), receiptKnown: false };
        const managedRequest = seal(request);
        const [saved] = await db.update(deliveryJobs).set({ managedRequest }).where(ownsLease(job)).returning({ id: deliveryJobs.id });
        if (!saved) return { status: 'uncertain', detail: 'The email worker lost its lease before submission.' };
        job.managedRequest = managedRequest;
      }
      body = request.body;
      if (job.kind === 'review_due') reviewPayload = payload;
    } else if (!request) {
      return { status: 'cancelled', detail: 'No longer needed' };
    }
  }

  let reply;
  if (body !== undefined && reviewPayload && job.companyId) {
    const { companyId } = job;
    const payload = reviewPayload;
    // Member changes lock this company before updating the reviewer. Hold the shared lock through submission.
    reply = await db.transaction(async tx => {
      const [company] = await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for('share');
      if (!company || !await stillWanted(tx, job, payload)) return undefined;
      return managedEmail(job.id, body);
    });
    if (!reply) {
      body = undefined;
      if (!wasSaved) {
        job.managedRequest = null;
        return { status: 'cancelled', detail: 'No longer needed' };
      }
    }
  }
  // The job's UUID identifies one logical message. A lost POST must replay these exact saved bytes.
  reply ??= await managedEmail(job.id, body);
  if ('receipt' in reply) {
    const outcome = receiptOutcome(reply.receipt);
    if (outcome.receiptKnown && request && !request.receiptKnown) {
      job.managedRequest = seal({ ...request, receiptKnown: true });
    }
    return { ...outcome, posted: body !== undefined };
  }

  if (reply.error === 'invalid_request' || reply.error === 'key_conflict') {
    return { status: 'failed', posted: true, detail: reply.error === 'key_conflict'
      ? 'Neander rejected a conflicting request for this job ID. Review the job before creating another email.'
      : 'Neander rejected the request before queuing the email.' };
  }
  if (request?.receiptKnown) {
    return {
      status: job.previousStatus === 'queued' ? 'queued' : 'uncertain',
      detail: 'Neander could not refresh the saved email receipt. Neander Time Tracking will check again.',
      pollSeconds: 300,
    };
  }
  return {
    status: 'uncertain',
    detail: body === undefined
      ? 'The email is no longer needed. Neander Time Tracking will only look for a receipt for its earlier attempt.'
      : 'Neander did not confirm whether it queued the email. Neander Time Tracking will retry this same request when applicable.',
    pollSeconds: body === undefined ? 3600 : 60,
    posted: body !== undefined && reply.error !== 'not_configured',
  };
}

export async function runJobs(options: { db?: Database; now?: Date; limit?: number } = {}) {
  const db = options.db ?? getDatabase().db;
  // Legacy providers have no managed receipt key for an in-flight send.
  const stale = await db.transaction(async (tx) => {
    const rows = await tx.update(deliveryJobs).set({ status: 'uncertain', lastError: 'The earlier provider may have accepted this email. Check the previous provider before sending again.' }).where(and(eq(deliveryJobs.status, 'processing'), isNull(deliveryJobs.managedRequest), sql`${deliveryJobs.nextAt} <= now()`)).returning({ id: deliveryJobs.id, companyId: deliveryJobs.companyId });
    if (rows.length) await tx.insert(deliveryAttempts).values(rows.map((row) => ({ companyId: row.companyId, jobId: row.id, status: 'uncertain', detail: 'Legacy worker interrupted while sending' })));
    return rows.length;
  });
  // Transaction-scoped lock, so only one runner schedules reminders and the lock is released at commit.
  const reminders = await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext('tempo-tick')) as locked`);
    return rows[0]?.locked ? enqueueDueReminders(tx, options.now) : 0;
  });
  const results: { id: string; status: string }[] = [];
  const limit = options.limit ?? 20;
  // Reserve a quarter of the batch, up to five claims. Unused slots go back to the shared queue.
  let recoverySlots = Math.min(5, Math.floor(limit / 4));
  for (let index = 0; index < limit; index += 1) {
    const recovery = index < recoverySlots ? await claimNext(db, true) : null;
    if (!recovery) recoverySlots = 0;
    const job = recovery ?? await claimNext(db);
    if (!job) break;
    let outcome: Outcome;
    try {
      outcome = await deliver(db, job);
    } catch {
      outcome = { status: 'uncertain', detail: 'The worker could not finish checking this email.', pollSeconds: job.managedRequest ? 60 : undefined };
    }
    try {
      await finish(db, job, outcome);
    } catch {
      // Leave the lease in place. The next worker recovers persisted managed requests after expiry.
      outcome = { status: 'uncertain', detail: 'The worker could not record the result.' };
    }
    results.push({ id: job.id, status: outcome.status });
  }
  return { stale, reminders, processed: results.length, results };
}

// A retry requeues an unsent job. A deliberate reissue after a definitive result creates one new job.
export async function retryDelivery(db: Database, companyId: string, actorId: string, jobId: string, action: 'retry' | 'reissue') {
  return db.transaction(async (tx) => {
    const [job] = await tx.select().from(deliveryJobs).where(and(eq(deliveryJobs.companyId, companyId), eq(deliveryJobs.id, jobId))).for('update');
    if (!job) return null;
    if (action === 'reissue') {
      if (!canReissueDelivery(job)) return { job, retried: false as const };
      const eventKey = `reissue:${job.id}`;
      const [existing] = await tx.select().from(deliveryJobs).where(eq(deliveryJobs.eventKey, eventKey)).limit(1);
      if (existing) return { job: existing, retried: true as const };
      let payload: MailPayload;
      try { payload = unseal(job.payload); }
      catch { return { job, retried: false as const }; }
      if (!await stillWanted(tx, job, payload)) return { job, retried: false as const };
      if (job.kind === 'invitation' && !await canAdmitInvitation(tx, companyId)) {
        return { job, retried: false as const, rateLimited: true as const };
      }
      const [replacement] = await tx.insert(deliveryJobs).values({
        companyId, kind: job.kind, eventKey, payload: job.payload,
        createdAt: job.kind === 'invitation' ? sql`statement_timestamp()` : undefined,
      }).returning();
      await tx.insert(deliveryAttempts).values({
        companyId, jobId: job.id, status: 'reissued', detail: 'Administrator queued a replacement after a definitive outcome.',
      });
      await audit(tx, companyId, actorId, 'delivery_reissued', job.id, { kind: job.kind, previousStatus: job.status, replacementId: replacement.id });
      return { job: replacement, retried: true as const };
    }
    if (!canRetryDelivery(job)) return { job, retried: false as const };
    const [updated] = await tx.update(deliveryJobs).set({ status: 'pending', attempts: 0, nextAt: sql`now()`, lastError: null }).where(eq(deliveryJobs.id, job.id)).returning();
    await tx.insert(deliveryAttempts).values({ companyId, jobId: job.id, status: 'pending', detail: `Retry requested by an administrator (was ${job.status})` });
    await audit(tx, companyId, actorId, 'delivery_retried', job.id, { kind: job.kind, previousStatus: job.status });
    return { job: updated, retried: true as const };
  });
}

export function authenticateTick(request: Request) {
  const secret = process.env.JOB_TICK_SECRET;
  if (!secret || secret.length < 32) throw new Response('Scheduler is not configured: set JOB_TICK_SECRET (32+ characters).', { status: 401 });
  const value = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${secret}`);
  if (value.length !== expected.length || !timingSafeEqual(value, expected)) throw new Response('Scheduler authentication failed.', { status: 401 });
}
