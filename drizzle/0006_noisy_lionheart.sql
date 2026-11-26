ALTER TABLE "companies" ADD COLUMN "reminder_submit_weekday" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "reminder_submit_hour" integer DEFAULT 17 NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "reminder_review_weekday" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "reminder_review_hour" integer DEFAULT 9 NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_reminder_submit_weekday_check" CHECK ("companies"."reminder_submit_weekday" between 0 and 6);--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_reminder_review_weekday_check" CHECK ("companies"."reminder_review_weekday" between 0 and 6);--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_reminder_submit_hour_check" CHECK ("companies"."reminder_submit_hour" between 0 and 23);--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_reminder_review_hour_check" CHECK ("companies"."reminder_review_hour" between 0 and 23);