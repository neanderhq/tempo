import { desc, eq } from 'drizzle-orm';
import { authUser, auditEvents, members } from '../../db/schema';
import { jsonOk, requireActor, requireRole, runRoute } from '../../lib/api';

const actionLabels: Record<string, string> = { submit: 'Submitted the', resubmit: 'Submitted again the', approve: 'Approved a week', return: 'Sent a week back', withdraw: 'Took back the', reopen: 'Opened a week again', invalidate: 'Changed a submitted week, so it has to be submitted again', backup_exported: 'Created a backup', backup_restored: 'Restored a backup', timer_discarded: 'Discarded a timer', invitation_created: 'Invited', invitation_sent_again: 'Invited again', invitation_link_made: 'Made a private link for', invitation_cancelled: 'Cancelled the invitation for',
  member_updated: 'Changed a person', company_changed: 'Changed the company settings', logo_saved: 'Changed the company logo', logo_removed: 'Removed the company logo', cutoff_lock_changed: 'Changed the locked days', member_name_updated: 'Changed their name', delivery_retried: 'Tried an email again', delivery_reissued: 'Sent an email again', password_changed: 'Changed their password', password_reset_requested: 'Asked for a new password',
  session_revoked: 'Signed out one of their devices', sessions_revoked: 'Signed out their other devices', project_created: 'Added the project', project_renamed: 'Renamed the project', project_archived: 'Archived the project', project_restored: 'Restored the project',
  client_created: 'Added the client', client_renamed: 'Renamed the client', client_archived: 'Archived the client', client_restored: 'Restored the client', task_created: 'Added the task', task_renamed: 'Renamed the task', task_archived: 'Archived the task', task_restored: 'Restored the task',
  team_created: 'Added the team', team_renamed: 'Renamed the team', team_deleted: 'Deleted the team' };
function entityType(action: string, details: Record<string, unknown>) {
  if (action.includes('backup')) return 'Backup';
  if (action.includes('timer')) return 'Timer';
  if (details.weekStartDate || ['submit','resubmit','approve','return','withdraw','reopen','invalidate'].includes(action)) return 'Timesheet';
  if (action.startsWith('invitation_')) return 'Invitation';
  return action.startsWith('member') ? 'Person' : 'Record';
}
function summary(action: string, details: Record<string, unknown>) {
  if (action.startsWith('invitation_')) return `${actionLabels[action] ?? action} ${String(details.email ?? '')}`;
  if (action === 'approve' && details.ownWeek) return 'Approved their own week, no other reviewer';
  if (details.weekStartDate) {
    const date = new Date(`${details.weekStartDate}T00:00:00Z`).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    return `${actionLabels[action] ?? action} week of ${date}`;
  }
  const known = actionLabels[action];
  if (known && /^(project|client|task|team)_/.test(action)) return `${known} ${details.from ? `${details.from} to ` : ''}${String(details.name ?? '')}`;
  return known ?? action.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());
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
      return { ...event, actorName: actorName ?? actorEmail ?? 'System', entityType: entityType(event.action, details), summary: summary(event.action, details) };
    }));
  });
}
