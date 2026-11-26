import { authenticateTick, runJobs } from '../../../lib/jobs';
import { jsonOk, runRoute } from '../../../lib/api';

export const dynamic = 'force-dynamic';

// Scheduler entry point: Bearer JOB_TICK_SECRET runs one pass over every company's delivery queue.
export async function POST(request: Request) {
  return runRoute(async () => {
    authenticateTick(request);
    return jsonOk(await runJobs());
  });
}
