CREATE TABLE `campaign_research_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`research_status` text NOT NULL,
	`sources` text DEFAULT '[]' NOT NULL,
	`rules` text DEFAULT '[]' NOT NULL,
	`resources` text DEFAULT '[]' NOT NULL,
	`provided_assets` text DEFAULT '[]' NOT NULL,
	`creator_examples` text DEFAULT '[]' NOT NULL,
	`patterns` text DEFAULT '[]' NOT NULL,
	`observations` text DEFAULT '[]' NOT NULL,
	`inferences` text DEFAULT '[]' NOT NULL,
	`unknowns` text DEFAULT '[]' NOT NULL,
	`conflicts` text DEFAULT '[]' NOT NULL,
	`recommendations` text DEFAULT '[]' NOT NULL,
	`recommended_mode` text,
	`recommended_mode_reasoning` text,
	`mode_confidence_delta` integer DEFAULT 0 NOT NULL,
	`estimated_effort` text,
	`confidence` integer DEFAULT 0 NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `research_report_campaign_unique` ON `campaign_research_reports` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `content_learning_hypotheses` (
	`id` text PRIMARY KEY NOT NULL,
	`hypothesis` text NOT NULL,
	`evidence` text NOT NULL,
	`evidence_count` integer DEFAULT 0 NOT NULL,
	`confidence` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'PROPOSED' NOT NULL,
	`strategy_id` text,
	`campaign_id` text,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `content_postmortems` (
	`id` text PRIMARY KEY NOT NULL,
	`content_id` text NOT NULL,
	`campaign_id` text,
	`strategy_id` text,
	`expected_result` text NOT NULL,
	`actual_result` text,
	`performance_metrics` text,
	`observed_outcome` text,
	`comparison_to_campaign_examples` text,
	`hypotheses` text DEFAULT '[]' NOT NULL,
	`confidence` integer DEFAULT 0 NOT NULL,
	`recommendations` text DEFAULT '[]' NOT NULL,
	`status` text NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `postmortem_content_idx` ON `content_postmortems` (`content_id`);--> statement-breakpoint
CREATE TABLE `content_self_evaluations` (
	`id` text PRIMARY KEY NOT NULL,
	`content_id` text NOT NULL,
	`campaign_id` text,
	`asset_id` text,
	`technical_score` integer,
	`visual_score` integer,
	`audio_score` integer,
	`hook_score` integer,
	`campaign_fit_score` integer,
	`platform_fit_score` integer,
	`brand_fit_score` integer,
	`originality_score` integer,
	`compliance_score` integer,
	`overall_score` integer,
	`decision` text NOT NULL,
	`issues` text DEFAULT '[]' NOT NULL,
	`recommendations` text DEFAULT '[]' NOT NULL,
	`compliance_status` text NOT NULL,
	`confidence` integer NOT NULL,
	`attempt` integer DEFAULT 1 NOT NULL,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `self_eval_content_idx` ON `content_self_evaluations` (`content_id`);--> statement-breakpoint
CREATE INDEX `self_eval_campaign_idx` ON `content_self_evaluations` (`campaign_id`);--> statement-breakpoint
ALTER TABLE `content_assets` ADD `perceptual_hash` text;--> statement-breakpoint
ALTER TABLE `content_assets` ADD `parent_asset_id` text;--> statement-breakpoint
ALTER TABLE `content_assets` ADD `asset_path` text;--> statement-breakpoint
CREATE INDEX `content_assets_checksum_idx` ON `content_assets` (`checksum`);