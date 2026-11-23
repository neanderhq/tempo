import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: { absolute: 'Page not found · Tempo' } };

export default function NotFound() {
  return <main className="auth-shell"><section className="auth-card"><div className="brand"><span className="brand-mark">T</span><span>Tempo</span></div><h1>Page not found</h1><p className="muted">This page does not exist or has moved.</p><Link className="start-button" href="/">Open Tempo</Link></section></main>;
}
