CREATE TABLE `automation_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`mode` text DEFAULT 'watch' NOT NULL,
	`trigger` text NOT NULL,
	`conditions` text NOT NULL,
	`actions` text NOT NULL,
	`cooldown_min` integer DEFAULT 60 NOT NULL,
	`max_per_day` integer DEFAULT 10 NOT NULL,
	`hash` text NOT NULL,
	`previewed_hash` text,
	`previewed_at` text,
	`previewed_days` integer,
	`acted_by` text,
	`acted_at` text,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `automation_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`rule_id` integer NOT NULL,
	`rule_name` text NOT NULL,
	`trigger` text NOT NULL,
	`person_id` integer,
	`person_name` text,
	`outcome` text NOT NULL,
	`held` text,
	`cause` text NOT NULL,
	`results` text DEFAULT '[]' NOT NULL,
	`ended` integer DEFAULT false NOT NULL,
	`count` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `automation_runs_at` ON `automation_runs` (`at`);--> statement-breakpoint
CREATE INDEX `automation_runs_rule` ON `automation_runs` (`rule_id`,`person_id`,`at`);--> statement-breakpoint
CREATE TABLE `automation_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
