'use client';
import { useState } from 'react';
import { PendingLabel } from '@/components/house/motion';
import { Button } from '@/components/ui/button';
import { Badge, Fold, Notice, TableFrame } from '@/components/ui/display';
import { Field } from '@/components/ui/field';
import { FilePicker } from '@/components/ui/file-picker';
import { Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { SettingsSection } from '@/components/ui/settings';
import { Counted, Pager, usePages } from '../../frame/list';
import { say } from '../../frame/toast';
import { errorMessage, sendJson } from '../../lib/client-api';
import { changed } from '../../lib/data';
import { pluralCount } from '../../lib/display';

type Kind = 'people' | 'projects' | 'time';
type Row = { row: number; data: Record<string, string>; error: string | null };
type Result = { preview: Row[]; errors: { row: number; error: string }[] };
const kinds: Record<Kind, { label: string; columns: string; example: string; note: string }> = {
  people: { label: 'People', columns: 'email,role,timezone', example: 'maria@example.com,member,Europe/Rome', note: 'Only for people who already have an account here. Everybody else is invited under People.' },
  projects: { label: 'Projects and tasks', columns: 'client,project,code,billable,task,taskBillable', example: 'Acme,Website,WEB,true,Design,true', note: 'Clients that do not exist yet are added. Write true or false for billable.' },
  time: { label: 'Time', columns: 'email,date,client,project,code,seconds,notes,task,billable', example: 'maria@example.com,2026-12-01,Acme,Website,WEB,5400,Homepage,Design,true', note: 'One line is one entry. 5400 seconds are 1.5 hours. The person has to be on the project.' },
};

export function Import() {
  const [kind, setKind] = useState<Kind>('people'), [csv, setCsv] = useState(''), [checked, setChecked] = useState<(Result & { key: string }) | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState<'check' | 'import' | ''>(''), [picker, setPicker] = useState(0);
  const change = (text: string) => { setCsv(text); setChecked(null); setError(''); }, about = kinds[kind];
  async function run(what: 'check' | 'import') {
    if (busy) return;
    setBusy(what); setError('');
    try {
      if (what === 'check') { const key = crypto.randomUUID(), result = await sendJson<Result>('/api/imports', 'POST', { kind, csv, dryRun: true, idempotencyKey: key }); setChecked({ ...result, key }); }
      else if (checked) {
        const result = await sendJson<{ applied: number; errors: { row: number; error: string }[] }>('/api/imports', 'POST', { kind, csv, dryRun: false, idempotencyKey: checked.key });
        await changed();
        if (result.errors.length) setError(`${pluralCount(result.applied, 'line is', 'lines are')} imported. Not imported: ${result.errors.map((row) => `line ${row.row} (${row.error})`).join(', ')}`);
        else say(`${pluralCount(result.applied, 'line is', 'lines are')} imported`);
        setChecked(null); setCsv(''); setPicker((now) => now + 1);
      }
    } catch (failure) { setError(errorMessage(failure, 'The file could not be read. Try again.')); } finally { setBusy(''); }
  }
  return <SettingsSection title="Import" description="Bring in people, projects or time from a CSV file. You see every line before anything is saved.">
    <div data-panel="" className="grid gap-5 p-6">
      <Field label="What is in the file?" htmlFor="import-kind" className="sm:max-w-80"><Select id="import-kind" aria-label="What is in the file?" value={kind} onValueChange={(next) => { setKind(next as Kind); setChecked(null); setError(''); }} options={Object.entries(kinds).map(([value, { label }]) => ({ value, label }))} /></Field>
      <div className="text-sm text-muted-foreground"><p>The first line names the columns:</p><p className="mt-1 font-mono text-xs text-foreground [overflow-wrap:anywhere]">{about.columns}<br />{about.example}</p><p className="mt-2">{about.note}</p></div>
      <FilePicker key={picker} label="CSV file" accept=".csv,text/csv" onPick={(file) => { if (file) void file.text().then(change); else change(''); }} />
      <Fold inline title="Or paste the text"><Textarea aria-label="CSV text" rows={7} value={csv} spellCheck={false} onChange={(event) => change(event.target.value)} placeholder={`${about.columns}\n${about.example}`} className="font-mono text-xs" /></Fold>
      {error && <Notice tone="critical" role="alert">{error}</Notice>}
      {!checked && <div className="flex justify-end"><Button type="button" disabled={!csv.trim()} aria-disabled={Boolean(busy)} onClick={() => void run('check')}><PendingLabel busy={busy === 'check'} label="Check file" pending="Checking…" /></Button></div>}
    </div>
    {checked && <Preview rows={checked.preview} errors={checked.errors} busy={busy === 'import'} apply={() => void run('import')} />}
  </SettingsSection>;
}
function Preview({ rows, errors, busy, apply }: { rows: Row[]; errors: Result['errors']; busy: boolean; apply: () => void }) {
  const wrong = new Set(errors.map((item) => item.row)).size, columns = Object.keys(rows[0]?.data ?? {}), { shown, ...pages } = usePages(rows.toSorted((a, b) => Number(Boolean(b.error)) - Number(Boolean(a.error)) || a.row - b.row));
  return <section aria-label="What will be imported" className="mt-6">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p role="status" className="min-w-0 flex-1">{wrong ? `${pluralCount(wrong, 'line has', 'lines have')} a problem. Correct the file and check it again. Nothing is saved yet.` : `${pluralCount(rows.length, 'line is', 'lines are')} ready. Nothing is saved yet.`}</p>
      {!wrong && <Button type="button" aria-disabled={busy} onClick={() => { if (!busy) apply(); }}><PendingLabel busy={busy} label={`Import ${pluralCount(rows.length, 'line')}`} pending="Importing…" /></Button>}</div>
    <TableFrame label="Lines of the file"><thead><tr><th><Counted count={rows.length}>Line</Counted></th><th>Result</th>{columns.map((name) => <th key={name}>{name}</th>)}</tr></thead>
      <tbody>{shown.map((row) => <tr key={row.row}><td>{row.row}</td><td className="min-w-52">{row.error ? <span className="text-destructive">{row.error}</span> : <Badge tone="success">Ready</Badge>}</td>{columns.map((name) => <td key={name} className={name === 'notes' ? 'min-w-48' : 'whitespace-nowrap'}>{row.data[name]}</td>)}</tr>)}</tbody></TableFrame>
    <Pager label="Pages of lines" {...pages} /></section>;
}
