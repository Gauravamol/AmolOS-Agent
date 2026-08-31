CREATE TABLE `discovery_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`label` text,
	`enabled` integer DEFAULT 1 NOT NULL,
	`created_by` text,
	`last_scan_at` text,
	`last_status` text DEFAULT 'NEVER_SCANNED' NOT NULL,
	`last_summary` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discovery_sources_url_unique` ON `discovery_sources` (`url`);--> statement-breakpoint
CREATE INDEX `discovery_source_created_idx` ON `discovery_sources` (`created_at`);