CREATE TABLE `audience_insights` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`data` text NOT NULL,
	`data_available` integer DEFAULT false NOT NULL,
	`notes` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `audience_platform_unique` ON `audience_insights` (`platform`);--> statement-breakpoint
CREATE TABLE `campaign_requirements` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`content_mode` text NOT NULL,
	`content_mode_confidence` integer NOT NULL,
	`content_mode_reasoning` text NOT NULL,
	`candidates` text DEFAULT '[]' NOT NULL,
	`requirements` text NOT NULL,
	`conflicts` text DEFAULT '[]' NOT NULL,
	`ambiguities` text DEFAULT '[]' NOT NULL,
	`unknown_fields` text DEFAULT '[]' NOT NULL,
	`human_action_required` integer DEFAULT false NOT NULL,
	`human_action_reason` text,
	`compiled_by` text NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `campaign_requirements_campaign_unique` ON `campaign_requirements` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `compliance_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`status` text NOT NULL,
	`checks` text NOT NULL,
	`summary` text NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `compliance_campaign_idx` ON `compliance_checks` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `content_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text,
	`strategy_id` text,
	`source_type` text NOT NULL,
	`source_reference` text,
	`checksum` text,
	`provider` text,
	`metadata` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'PLANNED' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `content_assets_campaign_idx` ON `content_assets` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `content_calendar_items` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`platform` text,
	`campaign_id` text,
	`strategy_id` text,
	`scheduled_at` text,
	`status` text NOT NULL,
	`priority` integer DEFAULT 50 NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`execution_plan_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `calendar_scheduled_idx` ON `content_calendar_items` (`scheduled_at`);--> statement-breakpoint
CREATE INDEX `calendar_campaign_idx` ON `content_calendar_items` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `content_execution_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`content_mode` text NOT NULL,
	`status` text NOT NULL,
	`workflow` text DEFAULT '[]' NOT NULL,
	`platforms` text DEFAULT '[]' NOT NULL,
	`required_assets` text DEFAULT '[]' NOT NULL,
	`optional_assets` text DEFAULT '[]' NOT NULL,
	`generation_required` integer DEFAULT false NOT NULL,
	`generation_provider` text,
	`generation_provider_status` text DEFAULT 'NOT_APPLICABLE' NOT NULL,
	`strategy_required` integer DEFAULT false NOT NULL,
	`editing_required` integer DEFAULT false NOT NULL,
	`caption_plan` text DEFAULT '[]' NOT NULL,
	`hashtag_plan` text DEFAULT '[]' NOT NULL,
	`mention_plan` text DEFAULT '[]' NOT NULL,
	`cta_plan` text DEFAULT '[]' NOT NULL,
	`posting_schedule` text,
	`submission_plan` text DEFAULT '[]' NOT NULL,
	`compliance_requirements` text DEFAULT '[]' NOT NULL,
	`human_actions` text DEFAULT '[]' NOT NULL,
	`unknowns` text DEFAULT '[]' NOT NULL,
	`confidence` integer NOT NULL,
	`reasoning` text NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `content_execution_plan_campaign_unique` ON `content_execution_plans` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `content_experiments` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`hypothesis` text NOT NULL,
	`variants` text DEFAULT '[]' NOT NULL,
	`metric` text NOT NULL,
	`status` text DEFAULT 'PROPOSED' NOT NULL,
	`result` text,
	`confidence` integer,
	`strategy_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `content_ideas` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`concept` text NOT NULL,
	`source` text NOT NULL,
	`rationale` text NOT NULL,
	`campaign_id` text,
	`status` text DEFAULT 'IDEA' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `content_quality_scores` (
	`id` text PRIMARY KEY NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`factors` text NOT NULL,
	`total` integer,
	`reasoning` text NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `content_strategies` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`execution_plan_id` text,
	`objective` text,
	`audience` text,
	`concept` text,
	`hook` text,
	`format` text,
	`duration_seconds` integer,
	`story_structure` text,
	`visual_direction` text,
	`script` text,
	`cta` text,
	`caption` text,
	`hashtags` text DEFAULT '[]' NOT NULL,
	`thumbnail` text,
	`video_prompt` text,
	`image_prompt` text,
	`posting_recommendation` text,
	`experiment_hypothesis` text,
	`status` text NOT NULL,
	`provider` text,
	`model` text,
	`prompt_version` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`quality_score` integer,
	`quality_reasoning` text,
	`compliance_status` text DEFAULT 'PENDING' NOT NULL,
	`compliance_summary` text,
	`reasoning` text,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `content_strategies_campaign_idx` ON `content_strategies` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `llm_executions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_type` text NOT NULL,
	`prompt_version` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`input_hash` text NOT NULL,
	`input_preview` text NOT NULL,
	`output` text,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`duration_ms` integer,
	`success` integer NOT NULL,
	`error` text,
	`cost_class` text NOT NULL,
	`correlation_id` text NOT NULL,
	`campaign_id` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `llm_exec_campaign_idx` ON `llm_executions` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `llm_exec_created_idx` ON `llm_executions` (`created_at`);--> statement-breakpoint
CREATE TABLE `requirement_evidence` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`field` text NOT NULL,
	`value` text NOT NULL,
	`classification` text NOT NULL,
	`source_text` text,
	`source_reference` text NOT NULL,
	`interpretation` text NOT NULL,
	`confidence` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `requirement_evidence_campaign_idx` ON `requirement_evidence` (`campaign_id`);