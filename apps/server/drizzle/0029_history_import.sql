CREATE TABLE `history_imports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source` text NOT NULL,
	`instance_id` text NOT NULL,
	`label` text NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`finished_at` text,
	`actor` text,
	`cursor` integer DEFAULT 0 NOT NULL,
	`total` integer,
	`added` integer DEFAULT 0 NOT NULL,
	`duplicates` integer DEFAULT 0 NOT NULL,
	`skipped` integer DEFAULT 0 NOT NULL,
	`preview` text,
	`mapping` text DEFAULT '{}' NOT NULL,
	`new_accounts` text DEFAULT '[]' NOT NULL,
	`error` text,
	`options` text DEFAULT '{}' NOT NULL,
	`source_info` text
);
--> statement-breakpoint
CREATE INDEX `history_imports_created` ON `history_imports` (`created_at`);--> statement-breakpoint
ALTER TABLE `stream_history` ADD `import_id` integer;--> statement-breakpoint
CREATE INDEX `stream_history_import` ON `stream_history` (`import_id`,`started_at`) WHERE import_id is not null;