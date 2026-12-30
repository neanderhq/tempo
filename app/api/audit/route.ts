import { desc, eq } from 'drizzle-orm';
import { authUser, auditEvents, members } from '../../db/schema';
import { jsonOk, requireActor, requireRole, runRoute } from '../../lib/api';

const actionLabels: Record<string, string> = { submit: 'Submitted', resubmit: 'Resubmitted', approve: 'Approved', return: 'Returned', withdraw: 'Withdrew', reopen: 'Reopened', invalidate: 'Submission withdrawn by edit', backup_exported: 'Created a backup', backup_restored: 'Restored a backup', timer_discarded: 'Discarded a timer', invitation_created: 'Invited', invitation_sent_again: 'Invited again', invitation_link_made: 'Made a private link for', invitation_cancelled: 'Cancelled the invitation for' };
function entityType(action: string, details: Record<string, unknown>) {
  if (action.includes('backup')) return 'Backup';
  if (action.includes('timer')) return 'Timer';
  if (details.weekStartDate || ['submit','resubmit','approve','return','withdraw','reopen','invalidate'].includes(action)) return 'Timesheet';
  if (action.startsWith('invitation_')) return 'Invitation';
  return action.startsWith('member') ? 'Person' : 'Record';
}
function summary(action: string, subject: string, details: Record<string, unknown>) {
  if (action.startsWith('invitation_')) return `${actionLabels[action] ?? action} ${String(details.email ?? '')}`;
  if (action === 'approve' && details.ownWeek) return 'Approved their own week, no other reviewer';
  if (details.weekStartDate) {
    const date = new Date(`${details.weekStartDate}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    return `${actionLabels[action] ?? action} week of ${date}${details.revision ? `, revision ${details.revision}` : ''}`;
  }
  return actionLabels[action] ?? `${action.replaceAll('_', ' ')} · ${subject}`;
}
export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    const url = new URL(request.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 100), 1), 500);
    const rows = await db.select({ event: auditEvents, actorName: authUser.name, actorEmail: authUser.email }).from(auditEvents)
      .leftJoin(members, eq(members.id, auditEvents.actorId)).leftJoin(authUser, eq(authUser.id, members.userId))
      .where(eq(auditEvents.companyId, actor.companyId)).orderBy(desc(auditEvents.createdAt)).limit(limit);
    return jsonOk(rows.map(({ event, actorName, actorEmail }) => {
      const details = event.details as Record<string, unknown>;
      return { ...event, actorName: actorName ?? actorEmail ?? 'System', entityType: entityType(event.action, details), summary: summary(event.action, event.subject, details) };
    }));
  });
}
