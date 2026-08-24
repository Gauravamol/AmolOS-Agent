CREATE TABLE `campaign_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`task_type` text NOT NULL,
	`candidate_task_types` text DEFAULT '[]' NOT NULL,
	`required_capabilities` text DEFAULT '[]' NOT NULL,
	`platform_capabilities` text DEFAULT '[]' NOT NULL,
	`prohibited_capabilities` text DEFAULT '[]' NOT NULL,
	`evidence` text DEFAULT '[]' NOT NULL,
	`confidence` integer DEFAULT 0 NOT NULL,
	`reasoning` text DEFAULT '' NOT NULL,
	`ambiguities` text DEFAULT '[]' NOT NULL,
	`requirements` text DEFAULT '{}' NOT NULL,
	`human_action_required` integer DEFAULT 0 NOT NULL,
	`human_action_reason` text,
	`status` text DEFAULT 'COMPILED' NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `campaign_task_campaign_idx` ON `campaign_tasks` (`campaign_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_task_unique` ON `campaign_tasks` (`campaign_id`,`task_type`);--> statement-breakpoint
CREATE TABLE `email_classifications` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`subject` text NOT NULL,
	`received_at` text NOT NULL,
	`snippet` text DEFAULT '' NOT NULL,
	`classification` text NOT NULL,
	`campaign_id` text,
	`account_provider` text,
	`confidence` integer DEFAULT 0 NOT NULL,
	`reasoning` text DEFAULT '' NOT NULL,
	`action_items` text DEFAULT '[]' NOT NULL,
	`contains_verification_code` integer DEFAULT 0 NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `email_message_unique` ON `email_classifications` (`message_id`);--> statement-breakpoint
CREATE INDEX `email_campaign_idx` ON `email_classifications` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `human_checkpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text,
	`task_id` text,
	`correlation_id` text NOT NULL,
	`checkpoint` text NOT NULL,
	`reason` text NOT NULL,
	`question` text NOT NULL,
	`required_input` text NOT NULL,
	`workflow_state` text DEFAULT '{}' NOT NULL,
	`resolved_at` text,
	`response` text,
	`resume_outcome` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `human_checkpoint_campaign_idx` ON `human_checkpoints` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `human_checkpoint_open_idx` ON `human_checkpoints` (`resolved_at`);--> statement-breakpoint
CREATE TABLE `monetization_assessments` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`advertised_reward_cents` integer,
	`approval_probability` integer DEFAULT 0 NOT NULL,
	`production_effort_hours` integer DEFAULT 0 NOT NULL,
	`production_time_hours` integer DEFAULT 0 NOT NULL,
	`tool_cost_cents` integer DEFAULT 0 NOT NULL,
	`expected_reward_cents` integer DEFAULT 0 NOT NULL,
	`expected_value_per_hour_cents` integer DEFAULT 0 NOT NULL,
	`audience_fit_score` integer,
	`reach_potential_score` integer DEFAULT 0 NOT NULL,
	`reuse_value_score` integer DEFAULT 0 NOT NULL,
	`platform_monetization_potential` integer DEFAULT 0 NOT NULL,
	`campaign_duration_days` integer,
	`account_eligibility` integer DEFAULT 0 NOT NULL,
	`risk` integer DEFAULT 0 NOT NULL,
	`confidence` integer DEFAULT 0 NOT NULL,
	`dominant_objective` text DEFAULT 'CAMPAIGN_REWARD' NOT NULL,
	`reasoning` text DEFAULT '' NOT NULL,
	`unknowns` text DEFAULT '[]' NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `monetization_campaign_idx` ON `monetization_assessments` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `toolchain_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text,
	`campaign_id` text,
	`selections` text DEFAULT '[]' NOT NULL,
	`unsatisfied_capabilities` text DEFAULT '[]' NOT NULL,
	`status` text NOT NULL,
	`estimated_cost_class` text DEFAULT 'FREE' NOT NULL,
	`confidence` integer DEFAULT 0 NOT NULL,
	`reasoning` text DEFAULT '' NOT NULL,
	`decision_log` text DEFAULT '[]' NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `campaign_tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `toolchain_task_idx` ON `toolchain_plans` (`task_id`);