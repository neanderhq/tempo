'use client';

import { useCallback, useEffect, useState } from 'react';
import { AppShell, ErrorNote, Viewer, addDays, formatHours, localDate } from './app-shell';
import { apiDownload, apiRequest, errorMessage } from '../lib/client-api';
import { pluralCount } from '../lib/display';

type Row = { seconds: number | string; billableSeconds: number | string; name: string };
type Report = { totals: { seconds: number; billableSeconds: number }; byPerson: (Row & { memberId: string })[]; byProject: (Row & { projectId: string })[]; byClient: (Row & { clientId: string })[]; byTask: (Row & { taskId: string })[]; totalsByGroup: { people: number; projects: number; clients: number } };

export default function ReportsView() {
  return <AppShell page="reports" title="Reports" subtitle="Tracked time for the people you can see.">{(viewer) => <Reports viewer={viewer} />}</AppShell>;
}

function Table({ title, rows }: { title: string; rows: Row[] }) {
  return <section className="panel"><h2>{title}</h2>
    <div className="scroll-x" role="region" aria-label={title} tabIndex={0}><table className="data-table"><thead><tr><th scope="col">Name</th><th scope="col">Total</th><th scope="col">Billable</th></tr></thead>
      <tbody>{rows.map((row, index) => <tr key={`${row.name}-${index}`}><td>{row.name}</td><td>{formatHours(Number(row.seconds))}</td><td>{formatHours(Number(row.billableSeconds))}</td></tr>)}</tbody></table></div>
    {!rows.length && <p className="muted">No time in this period.</p>}
  </section>;
}

function Reports({ viewer }: { viewer: Viewer }) {
  const today = localDate();
  const [range, setRange] = useState({ from: `${today.slice(0, 8)}01`, to: today });
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    if (!range.from || !range.to) return;
    try { setReport(await apiRequest<Report>(`/api/reports?from=${range.from}&to=${range.to}`)); setError(''); }
    catch (caught) { setError(errorMessage(caught, 'Unable to load the report.')); }
  }, [range]);

  useEffect(() => { const handle = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(handle); }, [load]);

  async function download(kind: 'entries' | 'approved') {
    setBusy(kind); setError('');
    try {
      const { blob, filename } = await apiDownload(`/api/exports?kind=${kind}${kind === 'entries' ? `&from=${range.from}&to=${range.to}` : ''}`);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob); link.download = filename; link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (caught) { setError(errorMessage(caught, 'The export failed.')); }
    finally { setBusy(''); }
  }

  const canExport = viewer.member.role !== 'member';
  return <>
    <ErrorNote message={error} />
    <section className="panel">
      <div className="filter-row">
        <label>From<input type="date" value={range.from} max={range.to || undefined} onChange={(event) => setRange({ ...range, from: event.target.value })} /></label>
        <label>To<input type="date" value={range.to} min={range.from || undefined} onChange={(event) => setRange({ ...range, to: event.target.value })} /></label>
        <button className="quiet-button" onClick={() => setRange({ from: addDays(today, -6), to: today })}>Last 7 days</button>
      </div>
      {canExport && <div className="button-row"><button className="outline-button" disabled={Boolean(busy)} onClick={() => void download('entries')}>{busy === 'entries' ? 'Preparing…' : 'Export entries (CSV)'}</button><button className="outline-button" disabled={Boolean(busy)} onClick={() => void download('approved')}>{busy === 'approved' ? 'Preparing…' : 'Export approved timesheets (CSV)'}</button></div>}
    </section>
    {report && <>
      <div className="metric-row report-metrics"><div><span className="metric-label">Total</span><strong>{formatHours(report.totals.seconds)}</strong><small>{pluralCount(report.totalsByGroup.people, 'person', 'people')}</small></div><div><span className="metric-label">Billable</span><strong>{formatHours(report.totals.billableSeconds)}</strong><small>{pluralCount(report.totalsByGroup.projects, 'project', 'projects')}</small></div><div><span className="metric-label">Clients</span><strong>{report.totalsByGroup.clients}</strong><small>with time</small></div></div>
      <div className="report-grid"><Table title="By person" rows={report.byPerson} /><Table title="By project" rows={report.byProject} /><Table title="By client" rows={report.byClient} /><Table title="By task" rows={report.byTask} /></div>
    </>}
  </>;
}
