import { createHash } from 'node:crypto';
import { CreateScheduleCommand, SchedulerClient, UpdateScheduleCommand } from '@aws-sdk/client-scheduler';
import { appOrigin } from './jobs';

export async function enableManagedSchedule() {
  const region = process.env.AWS_REGION;
  const group = process.env.AWS_SCHEDULER_GROUP;
  const role = process.env.AWS_SCHEDULER_EXECUTION_ROLE_ARN;
  const target = process.env.TEMPO_JOBS_FUNCTION_ARN;
  const secret = process.env.JOB_TICK_SECRET;
  if (!region || !group || !role || !target || !secret || secret.length < 32) return 'unavailable';

  const suffix = createHash('sha256').update(appOrigin()).digest('hex').slice(0, 20);
  const schedule = {
    GroupName: group, Name: `tempo-jobs-${suffix}`, ScheduleExpression: 'rate(1 minute)',
    FlexibleTimeWindow: { Mode: 'OFF' as const },
    Target: { Arn: target, RoleArn: role, Input: JSON.stringify({ token: secret }),
      RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 300 } },
  };
  const client = new SchedulerClient({ region, maxAttempts: 1 });
  try {
    try { await client.send(new CreateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(8000) }); }
    catch (error) {
      if ((error as { name?: string }).name !== 'ConflictException') throw error;
      await client.send(new UpdateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(8000) });
    }
    return 'enabled';
  } catch {
    return 'failed';
  } finally {
    client.destroy();
  }
}
