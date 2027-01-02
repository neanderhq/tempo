'use client';
import { useState } from 'react';
import { CircleCheck } from 'lucide-react';
import { PendingLabel } from '@/components/house/motion';
import { SettingRow, SettingRows } from '@/components/house/setting-row';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/dialog';
import { Fold, Notice, TableFrame } from '@/components/ui/display';
import { FilePicker } from '@/components/ui/file-picker';
import { SettingsSection } from '@/components/ui/settings';
import { download } from '../../frame/download';
import { say } from '../../frame/toast';
import { errorMessage, sendJson } from '../../lib/client-api';
import { formatHours } from '../../lib/display';

type Sum = { entries: number; seconds: number; billableSeconds: number };
type Report = { ok: boolean; isolated: boolean; tables: { table: string; restored: number }[]; projects: { name?: string; backup: Sum; restored: Sum }[]; withoutProject: Sum; sha256: { table: string; ok: boolean }[] };
export function Backup() {
  const [busy, setBusy] = useState<'save' | 'restore' | ''>(''), [error, setError] = useState(''), [file, setFile] = useState<File | null>(null), [asked, setAsked] = useState(false), [report, setReport] = useState<Report | null>(null), [picker, setPicker] = useState(0);
  async function save() { setBusy('save'); setError(''); try { await download('/api/backups', { method: 'POST', body: JSON.stringify({ action: 'create' }) }); say('The backup is saved on this computer'); } catch (failure) { setError(errorMessage(failure, 'The backup could not be made. Try again.')); } finally { setBusy(''); } }
  async function restore() {
    setAsked(false);
    if (!file || busy) return;
    setBusy('restore'); setError(''); setReport(null);
    try {
      let backup: unknown;
      try { backup = JSON.parse(await file.text()); } catch { throw new Error('This is not a backup of this app. Choose the .json file you downloaded here.'); }
      setReport(await sendJson<Report>('/api/backups', 'POST', { backup })); setFile(null); setPicker((now) => now + 1);
    } catch (failure) { setError(errorMessage(failure, 'The backup could not be restored. Nothing was changed.')); } finally { setBusy(''); }
  }
  const seconds = report ? report.projects.reduce((sum, project) => sum + Number(project.restored.seconds), Number(report.withoutProject.seconds)) : 0;
  return <SettingsSection title="Backup" description="Keep a copy of everything in this company, or bring one back.">
    <SettingRows>
      <SettingRow id="backup-save" label="Download a backup" help="One file with all people, projects, time, weeks and approvals. Keep it safe: it holds everybody’s names, email addresses and hours."><Button type="button" variant="secondary" aria-disabled={busy === 'save'} onClick={() => { if (!busy) void save(); }}><PendingLabel busy={busy === 'save'} label="Download" pending="Preparing…" /></Button></SettingRow>
      <SettingRow id="backup-restore" label="Restore a backup" help="Creates a new company from the file. This company stays exactly as it is." control="wide"><div className="grid gap-3"><FilePicker key={picker} label="Backup file" accept="application/json,.json" onPick={(next) => { setFile(next); setError(''); setReport(null); }} />
        <div className="flex justify-end"><Button type="button" variant="secondary" disabled={!file} aria-disabled={busy === 'restore'} onClick={() => { if (!busy) setAsked(true); }}><PendingLabel busy={busy === 'restore'} label="Restore as a new company" pending="Restoring…" /></Button></div></div></SettingRow>
    </SettingRows>
    {error && <Notice tone="critical" role="alert" className="mt-4">{error}</Notice>}
    {report && <section aria-label="Result of the restore" data-panel="" className="mt-6"><div className="flex items-start gap-3 px-6 py-5"><CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" /><div role="status"><p className="font-medium">{report.ok && report.isolated ? 'The backup is restored as a new company.' : 'The restored company does not match the backup.'}</p><p className="text-muted-foreground">{formatHours(seconds)} of time in {report.projects.length} projects, checked against the file.</p>
      <p className="mt-2"><Button type="button" variant="secondary" onClick={() => window.location.assign('/')}>Reload the app</Button></p><p className="mt-2 text-xs text-muted-foreground">After a reload you can switch to it at the top of the side panel.</p></div></div>
      <Fold title="What was checked"><TableFrame framed={false} label="Restored rows"><thead><tr><th>Part</th><th>Rows</th><th>Same as in the file</th></tr></thead><tbody>{report.tables.map((row) => <tr key={row.table}><td>{row.table.replaceAll('_', ' ')}</td><td>{row.restored}</td><td>{report.sha256.find((check) => check.table === row.table)?.ok === false ? 'No' : 'Yes'}</td></tr>)}</tbody></TableFrame></Fold></section>}
    <Confirm open={asked} onOpenChange={setAsked} title="Restore this backup?" action="Restore" onConfirm={() => void restore()}>A new company with everything in {file?.name ?? 'the file'} is created beside this one. Nothing here is changed.</Confirm>
  </SettingsSection>;
}
