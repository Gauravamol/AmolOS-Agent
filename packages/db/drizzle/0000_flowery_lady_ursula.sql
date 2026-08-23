CREATE TABLE `agent_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`decision` text NOT NULL,
	`reasoning` text NOT NULL,
	`score_id` text,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `agent_events` (
	`id` text PRIMARY KEY NOT NULL,
	`event_type` text NOT NULL,
	`campaign_id` text,
	`task_id` text,
	`actor` text NOT NULL,
	`correlation_id` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `agent_event_correlation_idx` ON `agent_events` (`correlation_id`);--> statement-breakpoint
CREATE TABLE `agent_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`job_type` text NOT NULL,
	`state` text DEFAULT 'PENDING' NOT NULL,
	`idempotency_key` text,
	`payload` text,
	`result` text,
	`error` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 5 NOT NULL,
	`correlation_id` text NOT NULL,
	`campaign_id` text,
	`next_run_at` text NOT NULL,
	`claimed_at` text,
	`claimed_by` text,
	`started_at` text,
	`finished_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_task_idempotency_unique` ON `agent_tasks` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `agent_task_due_idx` ON `agent_tasks` (`state`,`next_run_at`);--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`action` text NOT NULL,
	`actor` text NOT NULL,
	`target_type` text,
	`target_id` text,
	`correlation_id` text,
	`details` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_correlation_idx` ON `audit_logs` (`correlation_id`);--> statement-breakpoint
CREATE TABLE `campaign_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`rule_key` text NOT NULL,
	`value` text,
	`evidence` text DEFAULT 'UNKNOWN' NOT NULL,
	`source_reference` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `campaign_scores` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`trust_score` integer,
	`economic_score` integer,
	`effort_score` integer,
	`risk_score` integer,
	`audience_fit_score` integer,
	`total_score` integer,
	`reasoning` text,
	`confidence` integer,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `campaign_state_history` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`from_state` text,
	`to_state` text NOT NULL,
	`transition_reason` text NOT NULL,
	`actor` text NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `csh_campaign_idx` ON `campaign_state_history` (`campaign_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `campaigns` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`source_url` text,
	`external_id` text,
	`name` text NOT NULL,
	`description` text,
	`status` text NOT NULL,
	`deadline` text,
	`reward_model` text,
	`cpm_advertised` integer,
	`platforms` text DEFAULT '[]' NOT NULL,
	`requirements` text,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `campaigns_status_idx` ON `campaigns` (`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_source_external_unique` ON `campaigns` (`source`,`external_id`);--> statement-breakpoint
CREATE TABLE `error_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`message` text NOT NULL,
	`retryable` integer NOT NULL,
	`severity` text NOT NULL,
	`source` text NOT NULL,
	`correlation_id` text,
	`details` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `error_log_correlation_idx` ON `error_logs` (`correlation_id`);--> statement-breakpoint
CREATE TABLE `oauth_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`status` text DEFAULT 'NOT_CONNECTED' NOT NULL,
	`encrypted_credentials` text,
	`account_name` text,
	`scopes` text,
	`last_checked_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_provider_unique` ON `oauth_connections` (`provider`);--> statement-breakpoint
CREATE TABLE `system_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`description` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`role` text DEFAULT 'admin' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);