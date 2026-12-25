'use client';

import { useState } from 'react';
import { AppShell, ErrorNote } from './app-shell';
import { apiRequest, errorMessage } from '../lib/client-api';

type PreviewRow = { row: number; data: Record<string, string>; error: string | null };
type Result = { batch: { id: string }; preview: PreviewRow[]; errors: Array<{ row: number; error: string }> };
type ImportKind = 'people' | 'projects' | 'time';
export default function ImportView() {
  const [kind, setKind] = useState<ImportKind>('people');
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  function changeCsv(value: string) { setCsv(value); setPreview(null); setIdempotencyKey(''); setMessage(''); }
  async function request(dryRun: boolean) {
    setBusy(true); setError(''); setMessage('');
    try {
      const key = dryRun ? crypto.randomUUID() : idempotencyKey;
      const result = await apiRequest<Result & { applied?: number }>('/api/imports', { method: 'POST', body: JSON.stringify({ kind, csv, dryRun, idempotencyKey: key }) });
      if (dryRun) { setIdempotencyKey(key); setPreview(result); setMessage('Dry run complete. Review every row below.'); }
      else { setPreview(null); setMessage(`${result.applied ?? 0} rows imported.`); }
    } catch (caught) { setError(errorMessage(caught, 'The import could not be completed.')); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (!preview || preview.errors.length || !preview.batch.id) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await apiRequest<{ applied: number }>('/api/imports', { method: 'POST', body: JSON.stringify({ kind, csv, dryRun: false, idempotencyKey }) });
      setMessage(`${result.applied} rows imported.`); setPreview(null); setIdempotencyKey('');
    } catch (caught) { setError(errorMessage(caught, 'The import could not be completed.')); }
    finally { setBusy(false); }
  }
  return <AppShell page="imports" eyebrow="Neander Time Tracking administration" title="Import" subtitle="Preview CSV changes before adding people, projects or time entries.">{(viewer) => viewer.member.role !== 'admin' ? <section className="panel"><ErrorNote message="Only admins can import company data." /></section> : <section className="panel"><div className="form-grid"><label>Import type<select value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); setPreview(null); setIdempotencyKey(''); }}><option value="people">People</option><option value="projects">Projects</option><option value="time">Time</option></select></label></div><label className="note-field">Paste CSV<textarea rows={9} value={csv} onChange={(event) => changeCsv(event.target.value)} placeholder={kind === 'people' ? 'email,role,timezone' : kind === 'projects' ? 'client,project,code,billable,task,taskBillable' : 'email,date,project,seconds,notes'} /></label><label>Or choose a CSV file<input type="file" accept=".csv,text/csv" onChange={(event) => { const file = event.target.files?.[0]; if (file) void file.text().then(changeCsv); }} /></label><div className="top-actions"><button className="outline-button" disabled={busy || !csv.trim()} onClick={() => void request(true)}>{busy ? 'Working…' : 'Dry run'}</button><button className="start-button" disabled={busy || !preview || !!preview.errors.length} onClick={() => void apply()}>Apply import</button></div><ErrorNote message={error} />{message && <p role="status" className="auth-message">{message}</p>}{preview && <div className="scroll-x" role="region" aria-label="Dry run results" tabIndex={0}><h2>Dry run results</h2><table className="data-table"><thead><tr><th>Row</th>{Object.keys(preview.preview[0]?.data ?? {}).map((header) => <th key={header}>{header}</th>)}<th>Result</th></tr></thead><tbody>{preview.preview.map((row) => <tr key={row.row}><td>{row.row}</td>{Object.keys(row.data).map((key) => <td key={key}>{row.data[key]}</td>)}<td>{row.error ?? 'Ready'}</td></tr>)}</tbody></table></div>}</section>}</AppShell>;
}
