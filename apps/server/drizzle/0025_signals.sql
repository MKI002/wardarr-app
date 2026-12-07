CREATE TABLE `signal_exceptions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`viewer_id` integer NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`rule` text,
	`until` text,
	`expires_at` text,
	`label` text,
	`signal_id` integer,
	`actor_id` text,
	`actor_name` text,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `signal_exceptions_viewer` ON `signal_exceptions` (`viewer_id`);--> statement-breakpoint
CREATE TABLE `signal_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `signals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule` text NOT NULL,
	`viewer_id` integer NOT NULL,
	`key` text NOT NULL,
	`first_at` text NOT NULL,
	`last_at` text NOT NULL,
	`count` integer DEFAULT 1 NOT NULL,
	`confidence` text NOT NULL,
	`score` real DEFAULT 0 NOT NULL,
	`evidence` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`status_at` text,
	`status_by_id` text,
	`status_by` text,
	`note` text,
	`via_signal_id` integer,
	`detected_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`resolved_at` text,
	`reopened_at` text,
	`reopened_why` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `signals_pattern` ON `signals` (`rule`,`viewer_id`,`key`);--> statement-breakpoint
CREATE INDEX `signals_viewer` ON `signals` (`viewer_id`,`last_at`);--> statement-breakpoint
CREATE INDEX `signals_status` ON `signals` (`status`,`last_at`);