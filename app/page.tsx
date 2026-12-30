import { titled } from './lib/page-title';
import { Timesheet } from './timesheet/timesheet';

export const metadata = titled('Timesheet');
export default function Page() { return <Timesheet />; }
