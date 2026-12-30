'use client';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CircleCheck, LockKeyhole } from 'lucide-react';
import { PageHeading } from '@/components/house/app-shell';
import { InitialsAvatar } from '@/components/house/initials-avatar';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Empty, TableFrame } from '@/components/ui/display';
import { PageTabs } from '@/components/ui/page-tabs';
import { SearchSelect } from '@/components/ui/search-select';
import { Counted, ListTools, NothingFound, Pager } from '../frame/list';
import { ListSkeleton, LoadFailed, StaleNote } from '../frame/load-state';
import { useViewer } from '../frame/viewer';
import { useAddress, Window } from '../frame/window';
import { useData } from '../lib/data';
import { formatHours, momentName, weekLabel } from '../lib/display';
import { workingTimezone } from '../lib/validation';
import { reviews } from '../lib/viewer-types';
import { partsIn } from '../lib/zone';
import { personName, type PersonRow } from '../settings/parts/person';
import { WeekReview } from './week-review';

type Bucket = 'submitted' | 'changes_requested' | 'approved' | 'missing';
type Item = { timesheet: { id: string | null; memberId: string; weekStartDate: string; submittedAt?: string | null; reviewedAt?: string | null }; person: { name: string | null; email: string | null }; totals?: { totalSeconds: number; billableSeconds: number } };
type Queue = { items: Item[]; total: number; page: number; pageSize: number; state: Bucket; counts: Record<Bucket, number> };
type Named = { id: string; name: string };
type Filters = { memberId: string; teamId: string; projectId: string; clientId: string; from: string; to: string };
const none: Filters = { memberId: '', teamId: '', projectId: '', clientId: '', from: '', to: '' };
const empty: Record<Bucket, [string, string]> = {
  submitted: ['Nothing waits for you', 'Submitted weeks of your people appear here.'], changes_requested: ['No week is sent back', 'Weeks you sent back stay here until the person submits them again.'],
  approved: ['No approved weeks yet', 'Weeks move here as soon as they are approved.'], missing: ['Nobody is missing', 'People who have not submitted a due week appear here. It looks at this week and the last one.'],
};

export function Approvals() {
  const viewer = useViewer(), [filters, setFilters] = useState(none), record = useAddress('week'), tab = useSearchParams().get('tab');
  const [memberId, week] = record.value?.split('_') ?? [];
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString(), url = (state: Bucket, page = 1) => `/api/review?state=${state}&page=${page}&pageSize=25${query ? `&${query}` : ''}`;
  const allowed = reviews(viewer), counts = useData<Queue>(allowed ? url('submitted') : null).data?.counts;
  if (!allowed) return <div data-panel=""><Empty icon={LockKeyhole} title="Approvals are for managers and admins">You do not check anybody’s weeks. Your own weeks are on the Timesheet page.</Empty></div>;
  const list = (state: Bucket) => <WeekList key={query} state={state} url={(page) => url(state, page)} filters={filters} setFilters={setFilters} open={(item) => record.open(`${item.timesheet.memberId}_${item.timesheet.weekStartDate}`)} />;
  return <>
    <PageHeading title="Approvals" description="Check the weeks people submit. Approve them, or send them back with a comment." />
    <PageTabs label="Weeks by status" initial={tab ?? undefined} tabs={([['submitted', 'Waiting'], ['changes_requested', 'Sent back'], ['approved', 'Approved'], ['missing', 'Missing']] as const).map(([value, label]) => ({ value, label, count: counts?.[value] ?? 0, content: list(value) }))} />
    <Window drawer wide open={Boolean(memberId && week)} onClose={record.close} title={week ? `Week of ${/^\d{4}-\d{2}-\d{2}$/.test(week) ? weekLabel(week) : week}` : ''}>{memberId && week && <WeekReview key={record.value} memberId={memberId} week={week} done={record.close} />}</Window>
  </>;
}

function WeekList({ state, url, filters, setFilters, open }: { state: Bucket; url: (page: number) => string; filters: Filters; setFilters: (filters: Filters) => void; open: (item: Item) => void }) {
  const { member, company } = useViewer(), zone = workingTimezone(member.timezone, company.timezone), [page, setPage] = useState(1), { data, error, stale, reload } = useData<Queue>(url(page));
  const people = useData<{ items: PersonRow[] }>('/api/members?pageSize=1000').data?.items ?? [], teams = useData<Named[]>('/api/teams').data ?? [], projects = useData<Named[]>('/api/projects?archived=true').data ?? [], clients = useData<Named[]>('/api/clients?archived=true').data ?? [];
  const today = partsIn(new Date(), zone).date, filtered = Object.values(filters).some(Boolean), named = (rows: Named[]) => rows.map((row) => ({ value: row.id, label: row.name })).sort((a, b) => a.label.localeCompare(b.label));
  const set = (values: Partial<Filters>) => { setFilters({ ...filters, ...values }); setPage(1); }, fit = 'md:!flex-[0_1_9.5rem] md:min-w-0';
  // Another tab's rows never show under this one, not even for a moment.
  const shown = data?.state === state ? data : undefined;
  return <>
    <ListTools>
      {member.role !== 'member' && <SearchSelect label="Person" value={filters.memberId} onPick={(memberId) => set({ memberId })} className={fit} options={[{ value: '', label: 'All people' }, ...people.map((person) => ({ value: person.id, label: personName(person), detail: person.email ?? undefined, person: true }))]} />}
      {teams.length > 0 && <SearchSelect label="Team" value={filters.teamId} onPick={(teamId) => set({ teamId })} className={fit} options={[{ value: '', label: 'All teams' }, ...named(teams)]} />}
      <SearchSelect label="Client" value={filters.clientId} onPick={(clientId) => set({ clientId })} className={fit} options={[{ value: '', label: 'All clients' }, ...named(clients)]} />
      <SearchSelect label="Project" value={filters.projectId} onPick={(projectId) => set({ projectId })} className={fit} options={[{ value: '', label: 'All projects' }, ...named(projects)]} />
      <DateField label="Weeks from" caption="From" value={filters.from} onChange={(from) => set({ from })} max={filters.to || undefined} today={today} weekStart={company.weekStart} clearable className={fit} />
      <DateField label="Weeks to" caption="To" value={filters.to} onChange={(to) => set({ to })} min={filters.from || undefined} today={today} weekStart={company.weekStart} clearable className={fit} />
    </ListTools>
    {!shown ? error ? <LoadFailed what="This list" error={error} retry={reload} /> : <ListSkeleton /> : <div data-refreshing={stale || undefined}><StaleNote error={error} retry={reload} />
      <TableFrame label="Weeks" after={!shown.items.length && (filtered ? <NothingFound what="weeks" clear={() => { setFilters(none); setPage(1); }} /> : <Empty icon={CircleCheck} title={empty[state][0]}>{empty[state][1]}</Empty>)}>
        <thead><tr><th><Counted count={shown.total}>Person</Counted></th><th className="max-sm:hidden">Week</th>{state !== 'missing' && <><th className="max-lg:hidden">{state === 'submitted' ? 'Submitted' : 'Decided'}</th><th className="text-end">Time</th><th className="text-end max-md:hidden">Billable</th></>}</tr></thead>
        <tbody>{shown.items.map((item) => { const name = personName(item.person), when = state === 'submitted' ? item.timesheet.submittedAt : item.timesheet.reviewedAt; return <tr key={`${item.timesheet.memberId}:${item.timesheet.weekStartDate}`} data-row="">
          <td><div className="flex min-w-0 items-center gap-3"><InitialsAvatar id={item.timesheet.memberId} name={name} size="small" /><div className="min-w-0"><button type="button" data-row-link="" aria-label={`${name}, week of ${weekLabel(item.timesheet.weekStartDate)}`} onClick={() => open(item)}>{name}{item.timesheet.memberId === member.id && ' (you)'}</button><p className="text-xs text-muted-foreground [overflow-wrap:anywhere]"><span className="max-sm:hidden">{item.person.email}</span><span className="sm:hidden">{weekLabel(item.timesheet.weekStartDate)}</span></p></div></div></td>
          <td className="whitespace-nowrap max-sm:hidden">{weekLabel(item.timesheet.weekStartDate)}</td>
          {state !== 'missing' && <><td className="whitespace-nowrap max-lg:hidden">{when ? momentName(when, zone) : <span className="text-muted-foreground">–</span>}</td><td className="text-end whitespace-nowrap tabular-nums">{formatHours(item.totals?.totalSeconds ?? 0)}</td><td className="text-end whitespace-nowrap tabular-nums max-md:hidden">{formatHours(item.totals?.billableSeconds ?? 0)}</td></>}</tr>; })}</tbody>
      </TableFrame><Pager label="Pages of weeks" page={page} pages={Math.ceil(shown.total / 25)} go={setPage} /></div>}
  </>;
}
