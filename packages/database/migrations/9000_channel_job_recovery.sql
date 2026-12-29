ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_state" text;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_max_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_next_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_last_failure_kind" text;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_last_error_message" text;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_last_error_type" text;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_exhausted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_jobs" ADD COLUMN IF NOT EXISTS "recovery_commander_notified_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_jobs_recovery_due_idx" ON "channel_jobs" USING btree ("recovery_next_at") WHERE "channel_jobs"."recovery_state" = 'scheduled';