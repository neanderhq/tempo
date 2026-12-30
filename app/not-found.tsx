import { NotFoundPage } from './frame/app-frame';
import { titled } from './lib/page-title';

export const metadata = titled('Page not found');
export default function NotFound() { return <NotFoundPage />; }
