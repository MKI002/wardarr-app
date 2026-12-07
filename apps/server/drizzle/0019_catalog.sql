CREATE TABLE `catalog_groups` (
	`group_key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`year` integer,
	`copies` integer NOT NULL,
	`servers` integer NOT NULL,
	`keeper_id` integer NOT NULL,
	`redundant_bytes` integer NOT NULL,
	`elsewhere_bytes` integer DEFAULT 0 NOT NULL,
	`exact` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `catalog_groups_bytes` ON `catalog_groups` (`redundant_bytes`);--> statement-breakpoint
CREATE TABLE `catalog_servers` (
	`instance_id` text PRIMARY KEY NOT NULL,
	`observed_since` text,
	`plays` integer DEFAULT 0 NOT NULL,
	`matched` integer DEFAULT 0 NOT NULL,
	`unmatchable` integer DEFAULT 0 NOT NULL,
	`generation` integer DEFAULT 0 NOT NULL,
	`first_counted_at` text,
	`counted_at` text,
	`last_count` integer,
	`short_streak` integer DEFAULT 0 NOT NULL,
	`count_state` text DEFAULT 'ok' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `catalog_summary` (
	`id` integer PRIMARY KEY NOT NULL,
	`at` text NOT NULL,
	`data` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `catalog_titles` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`instance_id` text NOT NULL,
	`item_key` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`norm` text NOT NULL,
	`year` integer,
	`imdb` text,
	`tmdb` text,
	`tvdb` text,
	`library` text,
	`seasons` integer,
	`episodes` integer,
	`files` integer DEFAULT 1 NOT NULL,
	`size_bytes` integer,
	`extra_bytes` integer,
	`resolution` text,
	`video_codec` text,
	`added_at` text,
	`seen_gen` integer DEFAULT 0 NOT NULL,
	`group_key` text,
	`plays` integer DEFAULT 0 NOT NULL,
	`viewers` integer DEFAULT 0 NOT NULL,
	`last_played_at` text,
	`quit_viewers` integer DEFAULT 0 NOT NULL,
	`finished_viewers` integer DEFAULT 0 NOT NULL,
	`quit_plays` integer DEFAULT 0 NOT NULL,
	`quit_at` integer,
	`ambiguous` integer DEFAULT false NOT NULL,
	`idle_since` text,
	`elsewhere_played_at` text,
	`elsewhere_played_on` text,
	`idle_sure` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_titles_item` ON `catalog_titles` (`instance_id`,`item_key`);--> statement-breakpoint
CREATE INDEX `catalog_titles_group` ON `catalog_titles` (`group_key`);--> statement-breakpoint
CREATE INDEX `catalog_titles_idle` ON `catalog_titles` (`idle_since`);--> statement-breakpoint
CREATE INDEX `catalog_titles_size` ON `catalog_titles` (`size_bytes`);--> statement-breakpoint
CREATE INDEX `catalog_titles_norm` ON `catalog_titles` (`norm`);--> statement-breakpoint
CREATE INDEX `catalog_titles_quit` ON `catalog_titles` (`quit_viewers`);--> statement-breakpoint
CREATE INDEX `stream_history_catalog` ON `stream_history` (`media_type`,`instance_id`,`title`,`user`);