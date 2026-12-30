import { and, eq } from 'drizzle-orm';
import { projectMembers } from '../db/schema';
import type { Database } from '../db';
import { workingTimezone } from './validation';

export function localToday(timezone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function validateWorkDates(workDates: readonly string[], timezone: string) {
  const today = localToday(timezone);
  const tomorrow = new Date(`${today}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const latest = tomorrow.toISOString().slice(0, 10);
  if (workDates.some((workDate) => workDate > latest)) return { message: 'Work date cannot be more than one day in the future.', status: 400 };
  return null;
}

export async function validateEntryTarget(db: Database, companyId: string, member: { id: string; timezone: string | null }, project: { id: string; archivedAt: Date | null }, workDate: string, timezone: string, cutoffLockDate: string | null, requireAssignment: boolean) {
  if (project.archivedAt) return { message: 'Archived projects cannot receive new time.', status: 409 };
  if (requireAssignment) {
    const [assignment] = await db.select({ id: projectMembers.memberId }).from(projectMembers).where(and(eq(projectMembers.companyId, companyId), eq(projectMembers.projectId, project.id), eq(projectMembers.memberId, member.id))).limit(1);
    if (!assignment) return { message: 'The target member requires project membership.', status: 403 };
  }
  const dateError = validateWorkDates([workDate], workingTimezone(member.timezone, timezone));
  if (dateError) return dateError;
  if (cutoffLockDate && workDate <= cutoffLockDate) return { message: 'The company cutoff locks this date.', status: 409 };
  return null;
}
