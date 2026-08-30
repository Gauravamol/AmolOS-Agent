CREATE TABLE `autopilot_lessons` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`category` text NOT NULL,
	`lesson` text NOT NULL,
	`detail` text,
	`source_url` text,
	`times_applied` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `autopilot_lesson_category_idx` ON `autopilot_lessons` (`category`,`created_at`);--> statement-breakpoint
CREATE TABLE `autopilot_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`trigger` text NOT NULL,
	`correlation_id` text NOT NULL,
	`campaign_id` text,
	`current_stage` text,
	`stages` text DEFAULT '[]' NOT NULL,
	`context` text DEFAULT '{}' NOT NULL,
	`summary` text,
	`error` text,
	`task_id` text,
	`started_at` text,
	`finished_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `autopilot_run_created_idx` ON `autopilot_runs` (`created_at`);