import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import './globals.css';
import './style.css';
import "./family-controls.css";
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

// Every page title reads "<page> · Tempo".
export const metadata: Metadata = {
  title: { template: '%s · Neander Time Tracking', default: 'Neander Time Tracking' },
  description: 'Simple team time tracking and weekly timesheets.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
