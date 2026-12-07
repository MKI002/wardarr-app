CREATE TABLE `stream_actions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`actor_id` text,
	`actor_name` text NOT NULL,
	`instance_id` text NOT NULL,
	`instance_name` text NOT NULL,
	`action` text NOT NULL,
	`viewer` text NOT NULL,
	`title` text NOT NULL,
	`text` text,
	`result` text NOT NULL,
	`error` text,
	`partial` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stream_actions_at` ON `stream_actions` (`at`);