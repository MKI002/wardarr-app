CREATE TABLE `privacy_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `stream_history` ADD `geo_kind` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `country` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `region` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `city` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `lat` real;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `lon` real;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `accuracy_km` integer;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `asn` integer;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `network` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `hosting` integer;