ALTER TABLE "time_entries" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "timers" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_without_project_check" CHECK ("time_entries"."project_id" is not null or ("time_entries"."task_id" is null and not "time_entries"."billable"));--> statement-breakpoint
ALTER TABLE "timers" ADD CONSTRAINT "timers_without_project_check" CHECK ("timers"."project_id" is not null or "timers"."task_id" is null);