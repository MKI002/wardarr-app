CREATE TABLE `viewer_accounts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`viewer_id` integer NOT NULL,
	`kind` text NOT NULL,
	`instance_id` text NOT NULL,
	`account` text NOT NULL,
	`label` text,
	`email` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `viewer_accounts_account` ON `viewer_accounts` (`kind`,`instance_id`,`account`);--> statement-breakpoint
CREATE INDEX `viewer_accounts_viewer` ON `viewer_accounts` (`viewer_id`);--> statement-breakpoint
CREATE TABLE `viewer_apart` (
	`a` text NOT NULL,
	`b` text NOT NULL,
	`at` text NOT NULL,
	`change_id` integer NOT NULL,
	PRIMARY KEY(`a`, `b`, `change_id`)
);
--> statement-breakpoint
CREATE INDEX `viewer_apart_change` ON `viewer_apart` (`change_id`);--> statement-breakpoint
CREATE TABLE `viewer_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`kind` text NOT NULL,
	`actor` text,
	`data` text DEFAULT '{}' NOT NULL,
	`undone_at` text
);
--> statement-breakpoint
CREATE INDEX `viewer_changes_at` ON `viewer_changes` (`at`);--> statement-breakpoint
CREATE TABLE `viewer_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`synced_play_id` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `viewers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
