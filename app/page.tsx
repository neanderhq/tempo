'use client';

import { useMemo, useState } from 'react';

const projects = [
  { name: 'Website refresh', client: 'Northwind', color: '#5e7cf5' },
  { name: 'Mobile onboarding', client: 'Acme Labs', color: '#ef9a63' },
  { name: 'Internal operations', client: 'Tempo', color: '#50a98e' },
];

const initialEntries = [
  { project: 'Website refresh', task: 'Design review', seconds: 3 * 3600 + 20 * 60, billable: true },
  { project: 'Mobile onboarding', task: 'Prototype', seconds: 2 * 3600 + 10 * 60, billable: true },
];

function formatHours(seconds: number) {
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60).toString().padStart(2, '0')}m`;
}

export default function Home() {
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState(initialEntries);
  const [duration, setDuration] = useState('');
  const totalSeconds = useMemo(() => entries.reduce((sum, entry) => sum + entry.seconds, 0), [entries]);

  function addEntry() {
    const value = duration.trim();
    const clock = /^(\d+):([0-5]\d)$/.exec(value);
    const seconds = clock ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 : Number(value) * 3600;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 86400) return;
    setEntries((current) => [...current, { project: 'Internal operations', task: 'Manual entry', seconds, billable: false }]);
    setDuration('');
  }

  return (
    <main className="tempo-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">T</span><span>Tempo</span></div>
        <nav aria-label="Primary navigation">
          <a className="nav-link active" href="#week"><span>▦</span> My week</a>
          <a className="nav-link" href="#today"><span>◷</span> Today</a>
          <a className="nav-link" href="#projects"><span>□</span> Projects</a>
          <a className="nav-link" href="#people"><span>♙</span> People</a>
        </nav>
        <div className="sidebar-foot"><span className="avatar">AM</span><div><strong>Alex Morgan</strong><small>Member</small></div><button className="icon-button" aria-label="Open account menu">•••</button></div>
      </aside>
      <section className="workspace">
        <header className="topbar"><div><p className="eyebrow">Monday, 22 November 2026</p><h1>My week</h1></div><div className="top-actions"><button className="quiet-button">⌘ K <span>Search</span></button><button className="quiet-button">?</button><button className="avatar">AM</button></div></header>
        <div className="content-grid">
          <section className="hero-card" aria-labelledby="timer-heading">
            <div><p className="eyebrow">Focus time</p><h2 id="timer-heading">{running ? 'Timer is running' : 'Ready when you are'}</h2><p className="muted">{running ? 'Website refresh · Design review' : 'Choose a project and start tracking'}</p></div>
            <div className="timer-controls"><select aria-label="Project" defaultValue="Website refresh"><option>Website refresh</option><option>Mobile onboarding</option><option>Internal operations</option></select><button className={running ? 'stop-button' : 'start-button'} onClick={() => setRunning((value) => !value)}>{running ? 'Stop timer' : 'Start timer'} <span>{running ? '■' : '▶'}</span></button></div>
          </section>
          <section className="metric-row" aria-label="Weekly summary"><div><span className="metric-label">This week</span><strong>{formatHours(totalSeconds)}</strong><small>of 40h target</small></div><div><span className="metric-label">Billable</span><strong>{formatHours(entries.filter((entry) => entry.billable).reduce((sum, entry) => sum + entry.seconds, 0))}</strong><small>82% of tracked</small></div><div><span className="metric-label">Remaining</span><strong>32h 30m</strong><small>until Friday</small></div></section>
          <section className="panel week-panel" id="week"><div className="panel-heading"><div><p className="eyebrow">Week of 21–27 Nov</p><h2>Weekly view</h2></div><div className="week-nav"><button className="quiet-button">←</button><button className="quiet-button">Today</button><button className="quiet-button">→</button></div></div><div className="week-grid">{['MON 21', 'TUE 22', 'WED 23', 'THU 24', 'FRI 25', 'SAT 26', 'SUN 27'].map((day, index) => <div className={`day-column ${index === 1 ? 'today' : ''}`} key={day}><span className="day-label">{day}</span><strong>{index === 1 ? formatHours(totalSeconds) : index < 5 ? '0h 00m' : '—'}</strong><div className="day-bar"><i style={{ width: index === 1 ? '48%' : '0%' }} /></div><small>{index === 1 ? '2 entries' : 'No time yet'}</small></div>)}</div></section>
          <section className="panel entries-panel" id="today"><div className="panel-heading"><div><p className="eyebrow">Tuesday, 22 November</p><h2>Today&apos;s entries</h2></div><button className="outline-button">Export</button></div><div className="entry-list">{entries.map((entry, index) => <div className="entry-row" key={`${entry.project}-${index}`}><span className="project-dot" style={{ background: projects[index % projects.length].color }} /><div className="entry-main"><strong>{entry.project}</strong><small>{entry.task} · {entry.billable ? 'Billable' : 'Non-billable'}</small></div><strong className="entry-time">{formatHours(entry.seconds)}</strong><button className="icon-button" aria-label={`More options for ${entry.project}`}>•••</button></div>)}</div><div className="manual-entry"><input aria-label="Manual duration" placeholder="Add time (h:mm or decimal)" value={duration} onChange={(event) => setDuration(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && addEntry()} /><button className="outline-button" onClick={addEntry}>Add time</button></div></section>
          <section className="panel insight-panel" id="projects"><p className="eyebrow">Keep it balanced</p><h2>One small step at a time.</h2><p className="muted">You&apos;re on track for your weekly target. Add notes as you go so your future self has the context.</p><div className="progress-track"><i style={{ width: '51%' }} /></div><small>20h 30m tracked · 19h 30m to go</small></section>
        </div>
      </section>
    </main>
  );
}
