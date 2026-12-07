CREATE TABLE `violation_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`kind` text NOT NULL,
	`viewer_id` integer,
	`signal_id` integer,
	`rule` text,
	`from_status` text,
	`to_status` text,
	`via_signal_id` integer,
	`actor_id` text,
	`actor_name` text,
	`note` text,
	`brief` text,
	`detail` text,
	`snapshot` text
);
--> statement-breakpoint
CREATE INDEX `violation_events_viewer` ON `violation_events` (`viewer_id`,`at`);--> statement-breakpoint
CREATE INDEX `violation_events_signal` ON `violation_events` (`signal_id`);--> statement-breakpoint
CREATE INDEX `violation_events_at` ON `violation_events` (`at`);--> statement-breakpoint
CREATE INDEX `violation_events_kind` ON `violation_events` (`kind`,`to_status`,`at`);--> statement-breakpoint
CREATE TABLE `violation_rollup` (
	`month` text NOT NULL,
	`viewer_id` integer NOT NULL,
	`rule` text NOT NULL,
	`mark` text NOT NULL,
	`n` integer NOT NULL,
	PRIMARY KEY(`month`, `viewer_id`, `rule`, `mark`)
);
--> statement-breakpoint
-- Signals that exist already get the events they would have had: raised when they were detected, and
-- the decision somebody made. The brief is what a live event keeps (see `briefOf`): the numbers and the
-- two ends as far as a country or a kind of place, no town, no region, no network (name or number). A confirmed signal keeps
-- a copy of its evidence, as a new confirmation does.
INSERT INTO `violation_events` (`at`, `kind`, `viewer_id`, `signal_id`, `rule`, `from_status`, `to_status`, `actor_id`, `actor_name`, `note`, `brief`, `snapshot`)
SELECT `at`, `kind`, `viewer_id`, `signal_id`, `rule`, `from_status`, `to_status`, `actor_id`, `actor_name`, `note`, `brief`, `snapshot` FROM (
  SELECT `detected_at` AS `at`, 'raised' AS `kind`, `viewer_id`, `id` AS `signal_id`, `rule`, NULL AS `from_status`, NULL AS `to_status`, NULL AS `actor_id`, NULL AS `actor_name`, NULL AS `note`,
    json_object('confidence', `confidence`, 'count', `count`, 'firstAt', `first_at`, 'lastAt', `last_at`, 'facts', json(json_remove(json_extract(`evidence`, '$.facts'), '$.network', '$.asn', CASE WHEN json_extract(`evidence`, '$.facts.subject') IS NOT NULL AND NOT (COALESCE(json_extract(`evidence`, '$.facts.reason'), '') <> 'hosting' AND json_extract(`evidence`, '$.facts.subject') GLOB '[A-Z][A-Z]') THEN '$.subject' ELSE '$.network' END)), 'caveats', json(json_extract(`evidence`, '$.caveats')),
      'ends', CASE COALESCE(json_array_length(json_extract(`evidence`, '$.plays')), 0)
        WHEN 0 THEN json_array()
        WHEN 1 THEN json_array(json_object('place', CASE WHEN json_extract(`evidence`, '$.plays[0].place') LIKE 'at:%' THEN 'at:' || COALESCE(json_extract(`evidence`, '$.plays[0].country'), '') || '||' ELSE json_extract(`evidence`, '$.plays[0].place') END, 'level', CASE WHEN json_extract(`evidence`, '$.plays[0].place') LIKE 'at:%' THEN 'country' ELSE json_extract(`evidence`, '$.plays[0].level') END, 'country', json_extract(`evidence`, '$.plays[0].country'), 'region', NULL, 'city', NULL, 'network', NULL))
        ELSE json_array(json_object('place', CASE WHEN json_extract(`evidence`, '$.plays[0].place') LIKE 'at:%' THEN 'at:' || COALESCE(json_extract(`evidence`, '$.plays[0].country'), '') || '||' ELSE json_extract(`evidence`, '$.plays[0].place') END, 'level', CASE WHEN json_extract(`evidence`, '$.plays[0].place') LIKE 'at:%' THEN 'country' ELSE json_extract(`evidence`, '$.plays[0].level') END, 'country', json_extract(`evidence`, '$.plays[0].country'), 'region', NULL, 'city', NULL, 'network', NULL),
          json_object('place', CASE WHEN json_extract(`evidence`, '$.plays[#-1].place') LIKE 'at:%' THEN 'at:' || COALESCE(json_extract(`evidence`, '$.plays[#-1].country'), '') || '||' ELSE json_extract(`evidence`, '$.plays[#-1].place') END, 'level', CASE WHEN json_extract(`evidence`, '$.plays[#-1].place') LIKE 'at:%' THEN 'country' ELSE json_extract(`evidence`, '$.plays[#-1].level') END, 'country', json_extract(`evidence`, '$.plays[#-1].country'), 'region', NULL, 'city', NULL, 'network', NULL)) END) AS `brief`,
    NULL AS `snapshot`, 0 AS `ord`
  FROM `signals`
  UNION ALL
  SELECT `status_at`, 'status', `viewer_id`, `id`, `rule`, 'new', `status`, `status_by_id`, `status_by`, `note`,
    json_object('confidence', `confidence`, 'count', `count`, 'firstAt', `first_at`, 'lastAt', `last_at`, 'facts', json(json_remove(json_extract(`evidence`, '$.facts'), '$.network', '$.asn', CASE WHEN json_extract(`evidence`, '$.facts.subject') IS NOT NULL AND NOT (COALESCE(json_extract(`evidence`, '$.facts.reason'), '') <> 'hosting' AND json_extract(`evidence`, '$.facts.subject') GLOB '[A-Z][A-Z]') THEN '$.subject' ELSE '$.network' END)), 'caveats', json(json_extract(`evidence`, '$.caveats')),
      'ends', CASE COALESCE(json_array_length(json_extract(`evidence`, '$.plays')), 0)
        WHEN 0 THEN json_array()
        WHEN 1 THEN json_array(json_object('place', CASE WHEN json_extract(`evidence`, '$.plays[0].place') LIKE 'at:%' THEN 'at:' || COALESCE(json_extract(`evidence`, '$.plays[0].country'), '') || '||' ELSE json_extract(`evidence`, '$.plays[0].place') END, 'level', CASE WHEN json_extract(`evidence`, '$.plays[0].place') LIKE 'at:%' THEN 'country' ELSE json_extract(`evidence`, '$.plays[0].level') END, 'country', json_extract(`evidence`, '$.plays[0].country'), 'region', NULL, 'city', NULL, 'network', NULL))
        ELSE json_array(json_object('place', CASE WHEN json_extract(`evidence`, '$.plays[0].place') LIKE 'at:%' THEN 'at:' || COALESCE(json_extract(`evidence`, '$.plays[0].country'), '') || '||' ELSE json_extract(`evidence`, '$.plays[0].place') END, 'level', CASE WHEN json_extract(`evidence`, '$.plays[0].place') LIKE 'at:%' THEN 'country' ELSE json_extract(`evidence`, '$.plays[0].level') END, 'country', json_extract(`evidence`, '$.plays[0].country'), 'region', NULL, 'city', NULL, 'network', NULL),
          json_object('place', CASE WHEN json_extract(`evidence`, '$.plays[#-1].place') LIKE 'at:%' THEN 'at:' || COALESCE(json_extract(`evidence`, '$.plays[#-1].country'), '') || '||' ELSE json_extract(`evidence`, '$.plays[#-1].place') END, 'level', CASE WHEN json_extract(`evidence`, '$.plays[#-1].place') LIKE 'at:%' THEN 'country' ELSE json_extract(`evidence`, '$.plays[#-1].level') END, 'country', json_extract(`evidence`, '$.plays[#-1].country'), 'region', NULL, 'city', NULL, 'network', NULL)) END),
    CASE WHEN `status` = 'confirmed' THEN json_object('rule', `rule`, 'key', `key`, 'person', (SELECT `name` FROM `viewers` WHERE `viewers`.`id` = `signals`.`viewer_id`), 'firstAt', `first_at`, 'lastAt', `last_at`, 'count', `count`, 'confidence', `confidence`, 'evidence', json(`evidence`)) END,
    1
  FROM `signals` WHERE `status` <> 'new' AND `status_at` IS NOT NULL
) ORDER BY `at`, `ord`;
