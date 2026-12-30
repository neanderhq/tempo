import type { ReactNode } from 'react';
import { SettingsFrame } from '../frame/settings-frame';

export default function SettingsLayout({ children }: { children: ReactNode }) { return <SettingsFrame>{children}</SettingsFrame>; }
