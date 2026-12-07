CREATE TABLE `standing_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`viewer_id` integer NOT NULL,
	`origin_id` integer NOT NULL,
	`origin_name` text NOT NULL,
	`kind` text NOT NULL,
	`signal_id` integer,
	`rule` text,
	`points` integer NOT NULL,
	`hold_days` integer NOT NULL,
	`fade_days` integer NOT NULL,
	`occurred_at` text NOT NULL,
	`at` text NOT NULL,
	`ends_at` text NOT NULL,
	`actor_id` text,
	`actor_name` text NOT NULL,
	`note` text,
	`withdrawn_at` text,
	`withdrawn_by` text,
	`withdrawn_why` text,
	`withdrawn_note` text
);
--> statement-breakpoint
CREATE INDEX `standing_events_viewer` ON `standing_events` (`viewer_id`,`at`);--> statement-breakpoint
CREATE INDEX `standing_events_ends` ON `standing_events` (`ends_at`);--> statement-breakpoint
CREATE INDEX `standing_events_signal` ON `standing_events` (`signal_id`);--> statement-breakpoint
CREATE TABLE `standing_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
