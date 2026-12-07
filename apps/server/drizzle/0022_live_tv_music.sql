CREATE TABLE `stream_live_hourly` (
	`instance_id` text NOT NULL,
	`hour` integer NOT NULL,
	`peak_streams` integer NOT NULL,
	`peak_channels` integer NOT NULL,
	`unnamed` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`instance_id`, `hour`)
);
--> statement-breakpoint
CREATE INDEX `stream_live_hourly_hour` ON `stream_live_hourly` (`hour`);--> statement-breakpoint
ALTER TABLE `stream_history` ADD `channel` text;--> statement-breakpoint
CREATE INDEX `stream_history_kind` ON `stream_history` (`media_type`,`started_at`);