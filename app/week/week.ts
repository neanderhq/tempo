import type { Tone } from '@/components/ui/display';

export type WeekState = 'draft' | 'submitted' | 'changes_requested' | 'approved';
export type Entry = {
  id: string; version: number; workDate: string; seconds: number; notes: string; billable: boolean; source: string; startedAt: string | null; endedAt: string | null;
  projectId: string | null; taskId: string | null; project: string | null; client: string | null; /** Other days of the same recording that have no project either. */ rest: { id: string; workDate: string; seconds: number }[]; task: string | null; projectArchivedAt: string | null; taskArchivedAt: string | null;
};
export type Step = { id: string; state: string; comment: string | null; createdAt: string; actorId: string | null; actorName: string | null };
export type Week = {
  timesheet: { id: string | null; state: WeekState; version: number; weekStartDate: string }; entries: Entry[]; totals: { totalSeconds: number; billableSeconds: number };
  person: { name: string | null; email: string } | null; returnComment: string | null; history: Step[]; ownApproval: boolean;
};
export const weekUrl = (week: string, memberId?: string) => `/api/timesheets?weekStartDate=${week}${memberId ? `&memberId=${memberId}` : ''}`;
export const stateWords: Record<WeekState | 'missing', [Tone, string]> = { draft: ['neutral', 'Not submitted'], submitted: ['info', 'Waiting for approval'], changes_requested: ['warning', 'Sent back'], approved: ['success', 'Approved'], missing: ['warning', 'Not submitted'] };

const fixed: Record<string, [Tone, string]> = {
  submitted: ['info', 'Submitted'], resubmitted: ['info', 'Submitted again'], approved: ['success', 'Approved'], withdrawn: ['neutral', 'Taken back'],
  'invalidated by edit': ['neutral', 'Changed, needs submitting again'], 'approved own week, no other reviewer': ['success', 'Approved their own week, because nobody else can'],
};
/** What one step of the history says, and the reviewer's own words when there are any. */
export function stepWords(step: Pick<Step, 'state' | 'comment'>): { tone: Tone; label: string; comment?: string } {
  const note = step.comment ?? '';
  if (fixed[note]) return { tone: fixed[note][0], label: fixed[note][1] };
  const [tone, label] = ({ changes_requested: ['warning', 'Sent back'], draft: ['neutral', 'Opened again'], approved: ['success', 'Approved'] } as Record<string, [Tone, string]>)[step.state] ?? ['info', 'Submitted'];
  return { tone, label, comment: note || undefined };
}
/** "7:30", the way a time is typed. Seconds of a timer stay visible, so saving never rounds them away. */
export function durationText(seconds: number) {
  const text = `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}`;
  return seconds % 60 ? `${text}:${String(seconds % 60).padStart(2, '0')}` : text;
}
