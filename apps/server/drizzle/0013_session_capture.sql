CREATE TABLE `stream_devices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`instance_id` text NOT NULL,
	`device_key` text NOT NULL,
	`name` text NOT NULL,
	`client` text,
	`platform` text,
	`app_version` text,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stream_devices_instance_key` ON `stream_devices` (`instance_id`,`device_key`);--> statement-breakpoint
CREATE TABLE `stream_hourly` (
	`instance_id` text NOT NULL,
	`hour` integer NOT NULL,
	`direct_play_min` integer DEFAULT 0 NOT NULL,
	`direct_stream_min` integer DEFAULT 0 NOT NULL,
	`transcode_min` integer DEFAULT 0 NOT NULL,
	`buffering_min` integer DEFAULT 0 NOT NULL,
	`kbps_sum` integer DEFAULT 0 NOT NULL,
	`kbps_n` integer DEFAULT 0 NOT NULL,
	`peak_kbps` integer DEFAULT 0 NOT NULL,
	`peak_streams` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`instance_id`, `hour`)
);
--> statement-breakpoint
CREATE TABLE `stream_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`instance_id` text NOT NULL,
	`item_key` text NOT NULL,
	`media_type` text NOT NULL,
	`title` text NOT NULL,
	`grandparent_title` text,
	`parent_title` text,
	`season` integer,
	`episode` integer,
	`year` integer,
	`imdb` text,
	`tmdb` text,
	`tvdb` text,
	`mbid` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stream_items_instance_key` ON `stream_items` (`instance_id`,`item_key`);--> statement-breakpoint
CREATE INDEX `stream_items_tmdb` ON `stream_items` (`tmdb`);--> statement-breakpoint
CREATE INDEX `stream_items_imdb` ON `stream_items` (`imdb`);--> statement-breakpoint
CREATE TABLE `stream_samples` (
	`play_id` integer NOT NULL,
	`minute` integer NOT NULL,
	`kbps` integer,
	`state` integer NOT NULL,
	`method` integer,
	`position_s` integer,
	PRIMARY KEY(`play_id`, `minute`)
);
--> statement-breakpoint
CREATE INDEX `stream_samples_minute` ON `stream_samples` (`minute`);--> statement-breakpoint
CREATE TABLE `stream_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `stream_history` ADD `source` text DEFAULT 'live' NOT NULL;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `item_ref` integer;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `device_ref` integer;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `address` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `play_method` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `source_kbps` integer;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `peak_kbps` integer;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `container` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `video_codec` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `audio_codec` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `audio_channels` integer;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `video_codec_out` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `audio_codec_out` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `subtitles` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `hdr` text;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `tonemapped` integer;--> statement-breakpoint
ALTER TABLE `stream_history` ADD `library` text;--> statement-breakpoint
CREATE INDEX `stream_history_user` ON `stream_history` (`user`,`started_at`);--> statement-breakpoint
CREATE INDEX `stream_history_device` ON `stream_history` (`device_ref`,`started_at`);--> statement-breakpoint
CREATE INDEX `stream_history_item` ON `stream_history` (`item_ref`);