import type { Metadata } from 'next';
import { Brand } from "./components/app-shell";
import Link from 'next/link';

export const metadata: Metadata = { title: { absolute: 'Page not found · Neander Time Tracking' } };

export default function NotFound() {
  return <main className="auth-shell"><section className="auth-card"><Brand auth /><h1>Page not found</h1><p className="muted">This page does not exist or has moved.</p><Link className="start-button" href="/">Open Neander Time Tracking</Link></section></main>;
}
