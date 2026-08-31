CREATE TABLE `browser_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`profile_dir` text NOT NULL,
	`status` text DEFAULT 'NEVER_LOGGED_IN' NOT NULL,
	`evidence` text,
	`screenshot` text,
	`credential_id` text,
	`last_check_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `browser_sessions_platform_unique` ON `browser_sessions` (`platform`);--> statement-breakpoint
CREATE INDEX `browser_session_updated_idx` ON `browser_sessions` (`updated_at`);