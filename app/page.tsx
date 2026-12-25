import type { Metadata } from 'next';
import TimesheetView from './components/timesheet-view';

// The root page shares the layout's segment, so the title template does not apply and the suffix is written out.
export const metadata: Metadata = { title: { absolute: 'Timesheet · Neander Time Tracking' } };

export default function Page() {
  return <TimesheetView />;
}
