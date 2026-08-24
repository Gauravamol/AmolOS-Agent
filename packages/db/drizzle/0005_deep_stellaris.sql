CREATE TABLE `campaign_completions` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`eligible` integer DEFAULT 0 NOT NULL,
	`recommendation` text NOT NULL,
	`conditions` text DEFAULT '[]' NOT NULL,
	`reasons` text DEFAULT '[]' NOT NULL,
	`capacity_released` integer DEFAULT 0 NOT NULL,
	`replacement_campaign_id` text,
	`replacement_detail` text,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `campaign_completion_campaign_idx` ON `campaign_completions` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `campaign_postmortems` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`planned_effort_hours` integer,
	`planned_reward_cents` integer,
	`planned_approval_probability` integer,
	`actual_effort_hours` integer,
	`actual_reward_cents` integer,
	`actual_approval` text NOT NULL,
	`content_performance` text,
	`submission_attempts` integer DEFAULT 0 NOT NULL,
	`rejection_reasons` text DEFAULT '[]' NOT NULL,
	`tool_cost_cents` integer,
	`time_cost_hours` integer,
	`lessons` text DEFAULT '[]' NOT NULL,
	`learning_entries` text DEFAULT '[]' NOT NULL,
	`confidence` integer DEFAULT 0 NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_postmortem_campaign_unique` ON `campaign_postmortems` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `campaign_rewards` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`submission_id` text,
	`advertised_reward_cents` integer,
	`expected_reward_cents` integer,
	`pending_reward_cents` integer,
	`approved_reward_cents` integer,
	`paid_reward_cents` integer,
	`currency` text DEFAULT 'USD' NOT NULL,
	`reward_source` text,
	`reward_timestamp` text,
	`state` text DEFAULT 'UNKNOWN' NOT NULL,
	`reconciliation` text,
	`economics` text,
	`confidence` integer DEFAULT 0 NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `campaign_reward_campaign_idx` ON `campaign_rewards` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `campaign_source_reliability` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`campaign_count` integer DEFAULT 0 NOT NULL,
	`approval_rate` integer,
	`rejection_rate` integer,
	`reward_variance_cents2` integer,
	`average_value_per_hour_cents` integer,
	`average_review_time_hours` integer,
	`completion_rate` integer,
	`reliability_score` integer,
	`notes` text DEFAULT '[]' NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_reliability_unique` ON `campaign_source_reliability` (`source`);--> statement-breakpoint
CREATE TABLE `campaign_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`state` text DEFAULT 'DRAFT' NOT NULL,
	`submission_mode` text DEFAULT 'MANUAL_ASSISTED' NOT NULL,
	`submission_platform` text,
	`external_ref` text,
	`external_status` text,
	`external_status_raw` text,
	`submission_hash` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`content_ids` text DEFAULT '[]' NOT NULL,
	`package_data` text DEFAULT '{}' NOT NULL,
	`requirements` text DEFAULT '{}' NOT NULL,
	`deadline_assessment` text DEFAULT '{}' NOT NULL,
	`validation` text DEFAULT '{}' NOT NULL,
	`attempt` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`rejection_analysis` text,
	`remediation` text,
	`confidence` integer DEFAULT 0 NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`submitted_at` text,
	`resolved_at` text,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_submission_idempotency_unique` ON `campaign_submissions` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `campaign_submission_campaign_idx` ON `campaign_submissions` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`campaign_id` text,
	`submission_id` text,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`severity` text DEFAULT 'info' NOT NULL,
	`dedup_key` text NOT NULL,
	`read_at` text,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `notification_dedup_idx` ON `notifications` (`dedup_key`,`created_at`);--> statement-breakpoint
CREATE INDEX `notification_created_idx` ON `notifications` (`created_at`);--> statement-breakpoint
CREATE TABLE `rejection_analyses` (
	`id` text PRIMARY KEY NOT NULL,
	`submission_id` text NOT NULL,
	`campaign_id` text NOT NULL,
	`reason` text NOT NULL,
	`source` text NOT NULL,
	`raw_external_reason` text,
	`campaign_rule_reference` text,
	`affected_content` text DEFAULT '[]' NOT NULL,
	`affected_proof` text DEFAULT '[]' NOT NULL,
	`severity` text NOT NULL,
	`category` text NOT NULL,
	`retryable` integer DEFAULT 0 NOT NULL,
	`recommended_fix` text,
	`remediation` text,
	`confidence` integer DEFAULT 0 NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`submission_id`) REFERENCES `campaign_submissions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `rejection_submission_idx` ON `rejection_analyses` (`submission_id`);--> statement-breakpoint
CREATE TABLE `reward_events` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`submission_id` text,
	`event_type` text NOT NULL,
	`amount_cents` integer,
	`currency` text DEFAULT 'USD' NOT NULL,
	`reward_source` text,
	`external_reference` text,
	`occurred_at` text NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `reward_event_campaign_idx` ON `reward_events` (`campaign_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `submission_history` (
	`id` text PRIMARY KEY NOT NULL,
	`submission_id` text NOT NULL,
	`from_state` text,
	`to_state` text NOT NULL,
	`reason` text NOT NULL,
	`actor` text NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`submission_id`) REFERENCES `campaign_submissions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `submission_history_submission_idx` ON `submission_history` (`submission_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `submission_proofs` (
	`id` text PRIMARY KEY NOT NULL,
	`proof_id` text NOT NULL,
	`campaign_id` text NOT NULL,
	`submission_id` text,
	`content_id` text,
	`proof_type` text NOT NULL,
	`source` text NOT NULL,
	`source_reference` text NOT NULL,
	`value` text NOT NULL,
	`checksum` text,
	`captured_at` text NOT NULL,
	`verification_status` text NOT NULL,
	`verification_detail` text DEFAULT '' NOT NULL,
	`confidence` integer DEFAULT 0 NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `submission_proof_unique` ON `submission_proofs` (`proof_id`);--> statement-breakpoint
CREATE INDEX `submission_proof_campaign_idx` ON `submission_proofs` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `submission_proof_submission_idx` ON `submission_proofs` (`submission_id`);