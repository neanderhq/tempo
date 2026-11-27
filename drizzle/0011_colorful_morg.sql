ALTER TABLE "companies" ADD COLUMN "reminder_submit_minute" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "reminder_review_minute" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_reminder_submit_minute_check" CHECK ("companies"."reminder_submit_minute" between 0 and 59);--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_reminder_review_minute_check" CHECK ("companies"."reminder_review_minute" between 0 and 59);