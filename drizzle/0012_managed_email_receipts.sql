ALTER TABLE "delivery_jobs" DROP CONSTRAINT "delivery_jobs_status_check";--> statement-breakpoint
ALTER TABLE "delivery_jobs" ADD COLUMN "managed_request" text;--> statement-breakpoint
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_status_check" CHECK ("delivery_jobs"."status" in ('pending', 'processing', 'retry', 'queued', 'provider_accepted', 'failed', 'rejected', 'expired', 'uncertain', 'not_configured', 'qa_blocked', 'cancelled'));
--> statement-breakpoint
-- A retry under a different provider cannot recover the original key. Leave those deliveries unresolved.
WITH quarantined AS (
  UPDATE delivery_jobs AS job
  SET status = 'uncertain',
      last_error = 'The earlier provider may have accepted this email. Check the previous provider before sending again.'
  WHERE job.status = 'retry'
     OR (job.status IN ('pending', 'failed') AND (
          (job.status = 'pending' AND job.attempts > 0)
          OR coalesce(job.last_error, '') LIKE '%gave up after%'
          OR EXISTS (
            SELECT 1 FROM delivery_attempts AS prior
            WHERE prior.job_id = job.id AND prior.status IN ('retry', 'uncertain', 'provider_accepted')
          )
     ))
  RETURNING job.id, job.company_id
)
INSERT INTO delivery_attempts (job_id, company_id, status, detail)
SELECT id, company_id, 'uncertain', 'Previous provider receipt could not be reconciled during the managed email transition'
FROM quarantined;
