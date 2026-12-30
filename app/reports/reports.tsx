'use client';
import { useState } from 'react';
import { ChartColumn, ChevronDown, Download } from 'lucide-react';
import { PageHeading, PanelHeading } from '@/components/house/app-shell';
import { PendingLabel } from '@/components/house/motion';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-field';
import { Empty, Numbers, ProgressBar, TableFrame } from '@/components/ui/display';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Menu } from '@/components/ui/row-menu';
import { Select } from '@/components/ui/select';
import { download } from '../frame/download';
import { ListTools, Pager } from '../frame/list';
import { LoadFailed, PageLoader, StaleNote } from '../frame/load-state';
import { say } from '../frame/toast';
import { useViewer } from '../frame/viewer';
import { errorMessage } from '../lib/client-api';
import { useData } from '../lib/data';
import { addDays, dayName, formatHours, pluralCount } from '../lib/display';
import { weekStartForDate } from '../lib/timesheet-calendar';
import { workingTimezone } from '../lib/validation';
import { partsIn } from '../lib/zone';

type Row = { name: string; project?: string; seconds: number | string; billableSeconds: number | string };
type Report = { from: string; to: string; totals: { seconds: number; billableSeconds: number }; byPerson: Row[]; byProject: Row[]; byClient: Row[]; byTask: Row[]; totalsByGroup: { people: number; projects: number; clients: number }; withoutProject: number };
const most = 50;
// A long list opens on request, so it never leaves the panel beside it mostly empty.
const few = 8;

export function Reports() {
  const { member, company } = useViewer(), today = partsIn(new Date(), workingTimezone(member.timezone, company.timezone)).date, week = weekStartForDate(today, company.weekStart), month = `${today.slice(0, 8)}01`, before = `${addDays(month, -1).slice(0, 8)}01`;
  const spans = { month: [month, today], week: [week, today], lastweek: [addDays(week, -7), addDays(week, -1)], lastmonth: [before, addDays(month, -1)] };
  const [range, setRange] = useState({ from: month, to: today }), [page, setPage] = useState(1), [busy, setBusy] = useState(false);
  const { data, error, stale, reload } = useData<Report>(`/api/reports?from=${range.from}&to=${range.to}&page=${page}&pageSize=${most}`);
  const change = (from: string, to: string) => { setRange({ from, to }); setPage(1); }, span = Object.entries(spans).find(([, [from, to]]) => from === range.from && to === range.to)?.[0] ?? '';
  async function save(kind: 'entries' | 'approved') { setBusy(true); try { await download(`/api/exports?kind=${kind}${kind === 'entries' ? `&from=${range.from}&to=${range.to}` : ''}`); say('The file is saved on this computer'); } catch (failure) { say(errorMessage(failure, 'The file could not be made. Try again.'), { problem: true }); } finally { setBusy(false); } }
  return <>
    <PageHeading title="Reports" description={member.role === 'member' ? 'Where your time went.' : member.role === 'admin' ? 'Where everybody’s time went.' : 'Where your time and the time of your people went.'}>
      {member.role !== 'member' && <Menu trigger={<Button type="button" variant="secondary" aria-disabled={busy}><Download aria-hidden="true" /><PendingLabel busy={busy} label="Export" pending="Export…" /><ChevronDown aria-hidden="true" /></Button>}>
        <DropdownMenuItem onSelect={() => void save('entries')}>Entries of this period (CSV)</DropdownMenuItem><DropdownMenuItem onSelect={() => void save('approved')}>All approved weeks (CSV)</DropdownMenuItem></Menu>}
    </PageHeading>
    <ListTools>
      <Select aria-label="Period" value={span} onValueChange={(next) => { const [from, to] = spans[next as keyof typeof spans]; change(from, to); }} className="md:w-40" options={[{ value: 'week', label: 'This week' }, { value: 'lastweek', label: 'Last week' }, { value: 'month', label: 'This month' }, { value: 'lastmonth', label: 'Last month' }, ...(span ? [] : [{ value: '', label: 'Own period', disabled: true }])]} />
      <DateField className="md:w-48" label="From" caption="From" value={range.from} max={range.to} today={today} weekStart={company.weekStart} onChange={(from) => { if (from) change(from, range.to); }} />
      <DateField className="md:w-48" label="To" caption="To" value={range.to} min={range.from} today={today} weekStart={company.weekStart} onChange={(to) => { if (to) change(range.from, to); }} />
    </ListTools>
    {!data ? error ? <LoadFailed what="The report" error={error} retry={reload} /> : <PageLoader /> : <div data-refreshing={stale || undefined} aria-busy={stale}><StaleNote error={error} retry={reload} />
      {!data.totals.seconds ? <div data-panel=""><Empty icon={ChartColumn} title="No time in this period">Nothing was tracked from {dayName(data.from)} to {dayName(data.to)}. Choose another period.</Empty></div> : <>
        <div data-panel="" className="mb-6 overflow-clip"><Numbers items={[{ name: 'Total', value: formatHours(data.totals.seconds), note: `${dayName(data.from)} to ${dayName(data.to)}` }, { name: 'Billable', value: formatHours(data.totals.billableSeconds), note: `${Math.round(data.totals.billableSeconds / data.totals.seconds * 100)}% of the total` }, member.role === 'member' ? { name: 'Clients', value: data.totalsByGroup.clients, note: 'with time' } : { name: 'People', value: data.totalsByGroup.people, note: 'with time' }, { name: 'Projects', value: data.totalsByGroup.projects, note: `for ${pluralCount(data.totalsByGroup.clients, 'client')}` }]} /></div>
        <div className="grid gap-6 xl:grid-cols-2">{member.role !== 'member' && <Part title="People" column="Person" rows={data.byPerson} all={data.totals.seconds} />}<Part title="Projects" column="Project" rows={data.byProject} all={data.totals.seconds} /><Part title="Clients" column="Client" rows={data.byClient} all={data.totals.seconds} /><Part title="Tasks" column="Task" rows={data.byTask} all={data.totals.seconds} /></div>
        <Pager label="Pages of the report" page={page} pages={Math.ceil(Math.max(data.totalsByGroup.people, data.totalsByGroup.projects + (data.withoutProject ? 1 : 0), data.totalsByGroup.clients + (data.withoutProject ? 1 : 0), page * most + (data.byTask.length === most ? 1 : 0) - (data.byTask.length || page === 1 ? 0 : most)) / most)} go={setPage} /></>}</div>}
  </>;
}
function Part({ title, column, rows, all }: { title: string; column: string; rows: Row[]; all: number }) {
  const [whole, setWhole] = useState(false), shown = whole ? rows : rows.slice(0, few);
  if (!rows.length) return null;
  return <section data-panel="" aria-label={title} className="min-w-0"><PanelHeading title={title} /><TableFrame framed={false} label={title}><thead><tr><th>{column}</th><th className="text-end">Total</th><th className="text-end max-sm:hidden">Billable</th></tr></thead>
    <tbody>{shown.map((row, index) => <tr key={`${row.name}-${index}`}><td className="w-full [overflow-wrap:anywhere]"><p className="mb-1.5">{row.name}{row.project && <span className="text-muted-foreground"> · {row.project}</span>}</p><ProgressBar percent={Number(row.seconds) / all * 100} /></td><td className="text-end align-top whitespace-nowrap tabular-nums">{formatHours(Number(row.seconds))}</td><td className="text-end align-top whitespace-nowrap tabular-nums max-sm:hidden">{formatHours(Number(row.billableSeconds))}</td></tr>)}</tbody></TableFrame>
    {rows.length > few && <div className="border-t border-edge px-3 py-2"><Button type="button" variant="ghost" size="sm" aria-expanded={whole} onClick={() => setWhole(!whole)}>{whole ? 'Show fewer' : `Show all ${rows.length}`}</Button></div>}</section>;
}
