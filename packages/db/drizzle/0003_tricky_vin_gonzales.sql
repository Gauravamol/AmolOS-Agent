CREATE TABLE `analytics_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`platform_post_id` text NOT NULL,
	`platform` text NOT NULL,
	`campaign_id` text,
	`content_id` text,
	`captured_at` text NOT NULL,
	`age_label` text NOT NULL,
	`metrics` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`correlation_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `analytics_post_idx` ON `analytics_snapshots` (`platform_post_id`,`captured_at`);--> statement-breakpoint
CREATE INDEX `analytics_campaign_idx` ON `analytics_snapshots` (`campaign_id`);--> statement-breakpoint
CREATE TABLE `platform_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`platform_post_id` text NOT NULL,
	`platform` text NOT NULL,
	`account_id` text,
	`campaign_id` text,
	`content_id` text NOT NULL,
	`asset_id` text,
	`url` text,
	`status` text NOT NULL,
	`published_at` text,
	`idempotency_key` text NOT NULL,
	`correlation_id` text NOT NULL,
	`metadata` text DEFAULT '{}' NOT NULL,
	`verification_status` text,
	`verification_detail` text,
	`error_code` text,
	`error_message` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `platform_post_idempotency_unique` ON `platform_posts` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `platform_post_campaign_idx` ON `platform_posts` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `platform_post_platform_idx` ON `platform_posts` (`platform`,`platform_post_id`);