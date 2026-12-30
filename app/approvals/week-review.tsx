'use client';
import { useState } from 'react';
import { PendingLabel, Shimmer } from '@/components/house/motion';
import { InitialsAvatar } from '@/components/house/initials-avatar';
import { Button } from '@/components/ui/button';
import { WindowBody } from '@/components/ui/dialog';
import { Badge, Notice } from '@/components/ui/display';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/input';
import { LoadFailed, StaleNote } from '../frame/load-state';
import { say } from '../frame/toast';
import { useViewer } from '../frame/viewer';
import { ApiError, errorMessage, sendJson } from '../lib/client-api';
import { changed, useData } from '../lib/data';
import { formatHours, shortDay } from '../lib/display';
import { workingTimezone } from '../lib/validation';
import { personName } from '../settings/parts/person';
import { WeekHistory } from '../week/history';
import { stateWords, weekUrl, type Week } from '../week/week';

type Action = 'approve' | 'return' | 'reopen';
/** One person's week as a reviewer needs it: every day with its projects and notes, who did what, and the decision below. */
export function WeekReview({ memberId, week, done }: { memberId: string; week: string; done: () => void }) {
  const { member, company } = useViewer(), zone = workingTimezone(member.timezone, company.timezone), { data, error, reload } = useData<Week>(weekUrl(week, memberId));
  const [writing, setWriting] = useState<'return' | 'reopen' | null>(null), [text, setText] = useState(''), [problem, setProblem] = useState(''), [busy, setBusy] = useState<Action | null>(null);
  if (!data) return <WindowBody>{error ? <LoadFailed what="This week" error={error} retry={reload} /> : <div role="status" className="grid gap-4"><span className="sr-only">Loading this week</span><Shimmer className="h-14 rounded-lg" /><Shimmer className="h-40 rounded-lg" /></div>}</WindowBody>;
  const { state, version } = data.timesheet, own = memberId === member.id, name = own ? 'You' : personName(data.person), who = personName(data.person), [tone, label] = stateWords[state];
  const days = [...new Set(data.entries.map((entry) => entry.workDate))], decides = state === 'submitted' && (!own || data.ownApproval), reopens = state === 'approved' && member.role === 'admin';
  async function act(action: Action) {
    if (busy) return;
    if (action !== 'approve' && !text.trim()) { setProblem(action === 'return' ? 'Write what needs to change, so the person knows.' : 'Write why you open this week again.'); return; }
    setBusy(action); setProblem('');
    try {
      await sendJson('/api/timesheets', 'POST', { action, memberId, weekStartDate: week, expectedVersion: version, ...(action === 'return' ? { comment: text.trim() } : action === 'reopen' ? { reason: text.trim() } : {}) });
      say(action === 'approve' ? `${own ? 'Your' : `${who}’s`} week is approved` : action === 'return' ? `The week is sent back to ${who}` : `${who}’s week is open again`);
      done(); void changed();
    } catch (failure) {
      setProblem(errorMessage(failure, 'This did not work. Try again.')); setBusy(null);
      // Somebody else was faster: the new state shows, and what was written stays in its field.
      if (failure instanceof ApiError && failure.status === 409) void changed();
    }
  }
  return <div className="flex min-h-0 flex-1 flex-col">
    <WindowBody className="gap-6">
      <div className="flex flex-wrap items-center gap-3"><InitialsAvatar id={memberId} name={who} size="small" /><div className="min-w-0 flex-1"><p className="font-medium [overflow-wrap:anywhere]">{who}{own && ' (you)'}</p><p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{data.person?.email}</p></div><Badge tone={tone}>{label}</Badge></div>
      <StaleNote error={error} retry={reload} />
      <dl className="grid grid-cols-3 divide-x divide-edge rounded-xl border border-edge">{[['Total', formatHours(data.totals.totalSeconds)], ['Billable', formatHours(data.totals.billableSeconds)], ['Days with time', days.length]].map(([title, value]) => <div key={title} className="px-4 py-3"><dt className="text-xs text-muted-foreground">{title}</dt><dd className="mt-0.5 text-lg leading-6 font-semibold tabular-nums">{value}</dd></div>)}</dl>
      {!days.length && <p className="text-muted-foreground">{name === 'You' ? 'You have' : `${name} has`} no time in this week.</p>}
      {days.map((day) => { const entries = data.entries.filter((entry) => entry.workDate === day); return <section key={day} aria-label={shortDay(day)}>
        <h3 className="flex items-baseline justify-between gap-3 border-b border-edge pb-2 font-semibold"><span>{shortDay(day)}</span><span className="tabular-nums">{formatHours(entries.reduce((sum, entry) => sum + entry.seconds, 0))}</span></h3>
        <ul className="divide-y divide-edge">{entries.map((entry) => <li key={entry.id} className="flex items-start justify-between gap-4 py-2.5"><div className="min-w-0"><p className="[overflow-wrap:anywhere]">{entry.project}</p><p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{[entry.client, entry.task, !entry.billable && 'Not billable'].filter(Boolean).join(' · ')}</p>{entry.notes && <p data-written="" className="mt-1 text-sm">{entry.notes}</p>}</div><span className="shrink-0 tabular-nums">{formatHours(entry.seconds)}</span></li>)}</ul></section>; })}
      {data.history.length > 0 && <section aria-label="History"><h3 className="mb-3 font-semibold">History</h3><WeekHistory steps={data.history} zone={zone} /></section>}
    </WindowBody>
    {(decides || reopens || (own && state === 'submitted') || writing) && <form aria-busy={Boolean(busy)} onSubmit={(event) => { event.preventDefault(); if (writing) void act(writing); }} className="grid shrink-0 gap-3 border-t border-edge px-6 py-4">
      {own && state === 'submitted' && <p className="text-sm text-muted-foreground">{data.ownApproval ? 'You are the only one who can approve weeks here, so you may approve your own. The history says so.' : 'Somebody else has to approve your own week.'}</p>}
      {writing && <Field label={writing === 'return' ? 'What needs to change?' : 'Why do you open this week again?'}><Textarea autoFocus rows={3} maxLength={2000} value={text} onChange={(event) => { setText(event.target.value); setProblem(''); }} /></Field>}
      {writing && !decides && !reopens && <Notice tone="warning">Somebody else has already decided about this week, so this cannot be sent any more.</Notice>}
      {problem && <Notice tone="critical" role="alert">{problem}</Notice>}
      <div className="flex flex-wrap justify-end gap-2">{writing ? <><Button type="reset" variant="secondary" onClick={() => { setWriting(null); setText(''); setProblem(''); }}>Cancel</Button><Button type="submit" disabled={writing === 'return' ? !decides : !reopens} aria-disabled={Boolean(busy)}><PendingLabel busy={Boolean(busy)} label={writing === 'return' ? 'Send back' : 'Open week again'} pending="Saving…" /></Button></>
        : decides ? <>{!own && <Button type="button" variant="secondary" onClick={() => setWriting('return')}>Send back…</Button>}<Button type="button" aria-disabled={Boolean(busy)} onClick={() => void act('approve')}><PendingLabel busy={busy === 'approve'} label="Approve week" pending="Approving…" /></Button></>
          : reopens && <Button type="button" variant="secondary" onClick={() => setWriting('reopen')}>Open again…</Button>}</div>
    </form>}
  </div>;
}
