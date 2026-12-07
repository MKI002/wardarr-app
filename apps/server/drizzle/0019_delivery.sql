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
-- now. Older hours stay empty (unknown), never zero. Plays at home are those on a private or loopback address.
UPDATE `stream_hourly` SET
  `peak_total_kbps` = (select max(t) from (select sum(s.kbps) as t from stream_samples s
    join stream_history h on h.id = s.play_id
    where h.instance_id = stream_hourly.instance_id and s.minute / 60 = stream_hourly.hour group by s.minute)),
  `away_peak_kbps` = (select max(t) from (select
      sum(case when coalesce(h.geo_kind, '') in ('private', 'loopback') then 0 else s.kbps end) as t
    from stream_samples s join stream_history h on h.id = s.play_id
    where h.instance_id = stream_hourly.instance_id and s.minute / 60 = stream_hourly.hour group by s.minute)),
  `home_kbps_sum` = case when `kbps_n` > 0 then (select coalesce(sum(s.kbps), 0) from stream_samples s
    join stream_history h on h.id = s.play_id
    where h.instance_id = stream_hourly.instance_id and s.minute / 60 = stream_hourly.hour
      and coalesce(h.geo_kind, '') in ('private', 'loopback')) end,
  `home_kbps_n` = case when `kbps_n` > 0 then (select count(s.kbps) from stream_samples s
    join stream_history h on h.id = s.play_id
    where h.instance_id = stream_hourly.instance_id and s.minute / 60 = stream_hourly.hour
      and coalesce(h.geo_kind, '') in ('private', 'loopback')) end
WHERE `hour` >= (select min(minute) / 60 from stream_samples);
