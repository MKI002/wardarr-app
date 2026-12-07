CREATE TABLE `delivery_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `stream_hourly` ADD `peak_total_kbps` integer;--> statement-breakpoint
ALTER TABLE `stream_hourly` ADD `away_peak_kbps` integer;--> statement-breakpoint
ALTER TABLE `stream_hourly` ADD `home_kbps_sum` integer;--> statement-breakpoint
ALTER TABLE `stream_hourly` ADD `home_kbps_n` integer;--> statement-breakpoint
CREATE INDEX `stream_hourly_hour` ON `stream_hourly` (`hour`);--> statement-breakpoint
-- Hours whose measurements are still kept can say what they carried: fold those into the new columns
-- now, in one pass over the kept samples (the same fold the live roll-up uses). Hours whose samples are
-- gone are not matched and stay null (unknown), never zero. Plays at home are those on a private or
-- loopback address. Cost: one scan of stream_samples, then one update per hour: well under a second for
-- 200 000 samples (a first version with four subqueries per hour took 162 s at 950 000).
UPDATE `stream_hourly` SET
  `peak_total_kbps` = f.pt,
  `away_peak_kbps` = f.away,
  `home_kbps_sum` = f.home,
  `home_kbps_n` = f.hn
FROM (
  select instance_id, minute / 60 as hour, max(kbps_sum) as pt, max(away) as away, sum(home) as home,
    sum(home_n) as hn, sum(kbps_n) as kn
  from (
    select h.instance_id as instance_id, s.minute as minute, coalesce(sum(s.kbps), 0) as kbps_sum,
      count(s.kbps) as kbps_n,
      coalesce(sum(case when coalesce(h.geo_kind, '') in ('private', 'loopback') then 0 else s.kbps end), 0) as away,
      coalesce(sum(case when coalesce(h.geo_kind, '') in ('private', 'loopback') then s.kbps end), 0) as home,
      count(case when coalesce(h.geo_kind, '') in ('private', 'loopback') then s.kbps end) as home_n
    from stream_samples s join stream_history h on h.id = s.play_id
    group by h.instance_id, s.minute
  )
  group by instance_id, minute / 60
) f
WHERE f.instance_id = `stream_hourly`.`instance_id` AND f.hour = `stream_hourly`.`hour`
  AND f.kn > 0 AND `stream_hourly`.`kbps_n` > 0;