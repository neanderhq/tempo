import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import './globals.css';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { themeScript } from '@/components/house/theme';
import { AppFrame } from './frame/app-frame';
import { appName } from './lib/page-title';
import { visit } from './lib/viewer';

export const metadata: Metadata = {
  title: appName,
  description: 'Simple team time tracking and weekly timesheets.',
  icons: {
    icon: [{ url: '/icons/icon.svg', type: 'image/svg+xml', sizes: 'any' }, ...[16, 32, 48].map((size) => ({ url: `/icons/icon-${size}.png`, type: 'image/png', sizes: `${size}x${size}` }))],
    apple: [{ url: '/icons/icon-180.png', type: 'image/png', sizes: '180x180' }],
  },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };
export const dynamic = 'force-dynamic';

export default async function Layout({ children }: { children: ReactNode }) {
  return <html lang="en" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
    <body><AppFrame visit={await visit()}>{children}</AppFrame></body>
  </html>;
}
