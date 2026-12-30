import { InitialsAvatar } from '@/components/house/initials-avatar';
import { PersonHistory } from '@/components/house/person-history';
import { momentName } from '../lib/display';
import { stepWords, type Step } from './week';

/** Who did what with this week, newest first. */
export function WeekHistory({ steps, zone }: { steps: Step[]; zone: string }) {
  return <PersonHistory label="History of this week" entries={steps.map((step) => {
    const { tone, label, comment } = stepWords(step), name = step.actorName ?? 'Somebody who left';
    return { id: step.id, name, avatar: <InitialsAvatar id={step.actorId ?? step.id} name={name} size="small" />, timestamp: step.createdAt, displayTime: momentName(step.createdAt, zone), status: { tone, label }, comment };
  })} />;
}
