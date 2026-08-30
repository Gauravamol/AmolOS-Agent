CREATE TABLE `platform_credential_events` (
	`id` text PRIMARY KEY NOT NULL,
	`credential_id` text NOT NULL,
	`action` text NOT NULL,
	`actor` text NOT NULL,
	`detail` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `platform_credential_event_cred_idx` ON `platform_credential_events` (`credential_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `platform_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`status` text DEFAULT 'UNVERIFIED' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`encrypted_secret` text NOT NULL,
	`field_names` text NOT NULL,
	`masked_preview` text NOT NULL,
	`account_identifier` text,
	`token_state` text,
	`expires_at` text,
	`last_verified_at` text,
	`last_verified_result` text,
	`last_used_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `platform_credential_platform_idx` ON `platform_credentials` (`platform`,`enabled`);--> statement-breakpoint
CREATE INDEX `platform_credential_updated_idx` ON `platform_credentials` (`updated_at`);