// The public demo: the real web UI with the server replaced by recorded
// answers. Only the demo build (`vite build --mode demo`) includes this
// module; see docs/demo.md.
//
// The answers in fixtures.json were recorded from a real Wardarr server that
// talked to invented services (scripts/demo/capture.mjs). Timestamps are
// moved forward to today, so "3 minutes ago" stays 3 minutes ago. Changes a
// visitor makes live in memory and are gone after a reload.
import {
  classifyAddress,
  briefOf,
  csvRow,
  eventLabel,
  RULE_LABEL,
  summarize,
  GROUP_KINDS,
  type Group,
  cleanMessage,
  fullSpells,
  moreStreams,
  normalizeStanding,
  planRetention,
  previewConfirm,
  retentionPolicy,
  summarizeStanding,
  uplinkFor,
  type BackupKind,
  type RuleId,
  type StandingLine,
} from '@wardarr/core';
import { setDemoAvatars, setDemoPosters } from '../lib/media';
import recording from './fixtures.json';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface Answer {
  status: number;
  body: Json;
}

const data = recording as unknown as {
  capturedAt: string;
  fixtures: Record<string, Answer>;
  mutations: Record<string, Answer>;
};

// Invented faces for some of the demo's people; the others show their initials, as a person without a picture does.
const avatarFiles = import.meta.glob<string>('./avatars/person-*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});

const posterFiles = import.meta.glob<string>('./posters/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
});

// ------------------------------------------------------------------ time

const DAY = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Moves recorded timestamps to today. Release dates and far-future values stay. */
function shiftTimes(value: Json, shift: number, capturedAt: number): Json {
  if (typeof value === 'string') {
    const isIso = ISO.test(value);
    if (!isIso && !DATE.test(value)) return value;
    const t = Date.parse(isIso ? value : `${value}T12:00:00Z`);
    if (t < capturedAt - 400 * DAY || t > capturedAt + 30 * DAY) return value;
    if (isIso) return new Date(t + shift).toISOString();
    return new Date(t + Math.round(shift / DAY) * DAY).toISOString().slice(0, 10);
  }
  if (Array.isArray(value)) return value.map((v) => shiftTimes(v, shift, capturedAt));
  if (value && typeof value === 'object') {
    const out: Record<string, Json> = {};
    for (const [k, v] of Object.entries(value)) out[k] = shiftTimes(v, shift, capturedAt);
    return out;
  }
  return value;
}

// ---------------------------------------------------------------- answers

const capturedAt = Date.parse(data.capturedAt);
const shift = Date.now() - capturedAt;
const answers = new Map<string, Answer>();
for (const [key, answer] of Object.entries(data.fixtures)) {
  answers.set(normalize(key), shiftTimes(answer as unknown as Json, shift, capturedAt) as unknown as Answer);
}
const recordedMutations = data.mutations;
/** Path plus sorted query, so the order of parameters does not matter. */
function normalize(pathAndQuery: string): string {
  const url = new URL(pathAndQuery, 'http://demo.invalid');
  const params = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  const query = new URLSearchParams(params).toString();
  return query ? `${url.pathname}?${query}` : url.pathname;
}

const ok = (body: Json = { ok: true }, status = 200): Answer => ({ status, body });
const notFound = (): Answer => ({ status: 404, body: { error: 'notFound' } });
const body = (key: string): Json | undefined => answers.get(key)?.body;
const obj = (v: Json | undefined): Record<string, Json> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const list = (v: Json | undefined): Json[] => (Array.isArray(v) ? v : []);

// The minutes of each running stream are whole minutes since 1970, not text, so they move with the rest.
const liveRecording = answers.get('/api/streams/live');
if (liveRecording) {
  const minutes = Math.round(shift / 60_000);
  const live = obj(liveRecording.body);
  answers.set('/api/streams/live', {
    ...liveRecording,
    body: {
      ...live,
      sessions: list(live.sessions).map((s) => ({
        ...obj(s),
        timeline: list(obj(s).timeline).map((p) => {
          const point = list(p);
          return [Number(point[0]) + minutes, ...point.slice(1)];
        }),
      })),
    },
  });
}

/**
 * The history import counts by calendar month ("2026-03"), which the general shift does not know: its keys
 * move by the whole months between the recording and today, so the chart keeps its shape and its place.
 */
(() => {
  const was = new Date(capturedAt);
  const now = new Date();
  const months = (now.getUTCFullYear() - was.getUTCFullYear()) * 12 + now.getUTCMonth() - was.getUTCMonth();
  if (months === 0) return;
  const move = (month: string) => {
    const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + months, 1));
    return d.toISOString().slice(0, 7);
  };
  const preview = (v: Json | undefined): Json => {
    const p = obj(v);
    if (!p.months) return v ?? null;
    return { ...p, months: Object.fromEntries(Object.entries(obj(p.months)).map(([k, n]) => [move(k), n])) };
  };
  const job = (v: Json | undefined): Json => ({ ...obj(v), preview: preview(obj(v).preview) });
  const cover = answers.get('/api/history-import/coverage');
  if (cover)
    answers.set('/api/history-import/coverage', {
      ...cover,
      body: {
        ...obj(cover.body),
        months: list(obj(cover.body).months).map((m) => ({ ...obj(m), month: move(String(obj(m).month)) })),
      },
    });
  for (const [key, answer] of answers) {
    if (key === '/api/history-import')
      answers.set(key, {
        ...answer,
        body: { ...obj(answer.body), imports: list(obj(answer.body).imports).map(job) },
      });
    else if (/^\/api\/history-import\/\d+$/.test(key))
      answers.set(key, { ...answer, body: job(answer.body) });
  }
})();

/** Applies `change` to every recorded answer under a path prefix. */
function updateAll(prefix: string, change: (body: Json) => Json) {
  for (const [key, answer] of answers) {
    if (key.startsWith(prefix)) answers.set(key, { ...answer, body: change(answer.body) });
  }
}

// --------------------------------------------------------------------- GET

function get(path: string, url: URL): Answer {
  // Signals are recorded whole; each view, person and signal is cut out of that list as it stands now.
  if (path === '/api/signals') return signalsList(url);
  if (path === '/api/signals/exceptions') {
    const person = Number(url.searchParams.get('person')) || null;
    return ok({ exceptions: exceptionStore().filter((e) => !person || obj(e.person).id === person) });
  }
  if (path.startsWith('/api/standing')) return standingGet(path, url);
  if (path === '/api/automations') return ok(automationStore());
  if (path === '/api/automations/runs') return automationRuns(url);
  // The log is recorded whole and cut the same way: by group, person, detection, words and time.
  if (path === '/api/violations') return logList(url);
  if (path === '/api/violations/timeline') return logTimeline(url);
  const entry = /^\/api\/violations\/(\d+)$/.exec(path);
  if (entry) return logCase(Number(entry[1]));
  const one = /^\/api\/signals\/(\d+)$/.exec(path);
  if (one) {
    const found = signalStore().find((s) => Number(s.id) === Number(one[1]));
    return found ? ok(found) : notFound();
  }
  const exact = answers.get(normalize(`${path}${url.search}`));
  if (exact) return exact;
  // The recording was made in UTC; answers asked for another time zone use it.
  // A forced refresh ("Update now") answers with the recorded numbers too.
  if (url.searchParams.has('tz') || url.searchParams.has('refresh')) {
    const utc = new URL(url);
    utc.searchParams.delete('tz');
    utc.searchParams.delete('refresh');
    const answer = answers.get(normalize(`${path}${utc.search}`));
    if (answer) return answer;
  }

  // The latest plays of one person in a place are cut out of the place's recording.
  if (path === '/api/streams/origins/plays' && url.searchParams.has('person')) {
    const whole = new URL(url);
    whole.searchParams.delete('person');
    const answer = answers.get(normalize(`${path}${whole.search}`));
    const id = Number(url.searchParams.get('person'));
    if (answer)
      return ok({
        ...obj(answer.body),
        plays: list(obj(answer.body).plays).filter((p) => obj(obj(p).person).id === id),
      });
  }

  // Imported plays older than a number of days: counted from the coverage by month (whole months, as an estimate).
  if (path === '/api/history-import/older') {
    const days = Number(url.searchParams.get('days') ?? 0);
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 7);
    const cover = obj(body('/api/history-import/coverage'));
    const count = list(cover.months)
      .map(obj)
      .filter((m) => String(m.month) < cutoff)
      .reduce((s, m) => s + Number(m.imported ?? 0), 0);
    return ok({ count });
  }

  // A backup file needs a real server.
  if (/^\/api\/backups\/[^/]+\/download$/.test(path)) return { status: 409, body: { error: 'demo' } };

  // The calendar is recorded once; every range is cut out of that recording.
  if (path === '/api/calendar') return calendarRange(url);
  // Every scored file is recorded once; states and pages are cut out of it.
  if (path === '/api/quality/files') return qualityFiles(url);
  // The catalog's lists are recorded whole; filters, sorting and pages are cut out of them.
  if (path === '/api/catalog/titles') return catalogTitles(url);
  if (path === '/api/catalog/duplicates') return catalogDuplicates(url);
  if (path === '/api/catalog/unfinished') return catalogUnfinished(url);
  if (path === '/api/catalog/stale') return catalogStale(url);
  if (path === '/api/catalog/runway') return catalogRunway(url);

  // Search runs over everything Discover knows.
  if (path === '/api/discover/search') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const trending = obj(body('/api/discover?list=trending&page=1'));
    const results = list(trending.results).filter((r) =>
      String(obj(r).title ?? '')
        .toLowerCase()
        .includes(q),
    );
    return ok({ ...trending, page: 1, totalPages: 1, results });
  }
  // Later pages of a list are empty: the demo fits on the first page.
  const page = url.searchParams.get('page') ?? url.searchParams.get('skip');
  if (page && page !== '1' && page !== '0') {
    const first = new URL(url);
    first.searchParams.set(
      url.searchParams.has('page') ? 'page' : 'skip',
      url.searchParams.has('page') ? '1' : '0',
    );
    const answer = answers.get(normalize(`${path}${first.search}`));
    if (answer) return ok({ ...obj(answer.body), results: [] });
  }
  return notFound();
}

/**
 * The calendar recording, moved by whole days only, so episodes keep their
 * air time ("20:00") instead of drifting with the time of the visit.
 */
const calendar = (() => {
  const recorded = data.fixtures['/api/calendar'];
  if (!recorded) return null;
  const days = Math.round(shift / DAY) * DAY;
  return shiftTimes(recorded.body, days, capturedAt) as unknown as {
    sources: Json[];
    items: Array<{ date: string; allDay: boolean }>;
  };
})();

function calendarRange(url: URL): Answer {
  if (!calendar) return ok({ sources: [], items: [] });
  const start = Date.parse(url.searchParams.get('start') ?? '') || 0;
  const end = Date.parse(url.searchParams.get('end') ?? '') || Infinity;
  const items = calendar.items.filter((i) => {
    const t = Date.parse(i.allDay ? `${i.date.slice(0, 10)}T00:00:00Z` : i.date);
    return t + (i.allDay ? DAY : 0) >= start && t <= end;
  });
  return ok({ sources: calendar.sources, items: items as unknown as Json });
}

/**
 * The delivery numbers are counted in whole hours, days and weekdays: they move by whole days only, so the
 * busiest hour stays the busiest hour and its weekday still matches its date. Hours since 1970 are numbers
 * the general shift does not know, and the heat map rotates with the weekdays.
 */
(() => {
  const days = Math.floor(shift / DAY);
  const by = days * DAY;
  const hours = days * 24;
  for (const [key, answer] of Object.entries(data.fixtures)) {
    if (!key.startsWith('/api/delivery')) continue;
    const moved = shiftTimes(answer as unknown as Json, by, capturedAt) as unknown as Answer;
    if (key.startsWith('/api/delivery?')) {
      const r = obj(moved.body);
      const load = obj(r.load);
      const at = (v: Json | undefined) => (typeof v === 'number' ? v + hours : v);
      const week = list(r.week);
      const busiest = r.busiest ? obj(r.busiest) : null;
      moved.body = {
        ...r,
        buckets: list(r.buckets).map((b) => ({ ...obj(b), loadAt: at(obj(b).loadAt) ?? null })),
        load: {
          ...load,
          peakAt: at(load.peakAt) ?? null,
          spells: list(load.spells).map((s) => ({ ...obj(s), from: at(obj(s).from) ?? null })),
        },
        peakStreams: { ...obj(r.peakStreams), at: at(obj(r.peakStreams).at) ?? null },
        week: week.map((_, row) => week[(((row - days) % 7) + 7) % 7] ?? []),
        busiest: busiest ? { ...busiest, weekday: (((Number(busiest.weekday) + days) % 7) + 7) % 7 } : null,
      };
    }
    answers.set(normalize(key), moved);
  }
})();

/**
 * A new upload speed in the demo: the numbers that depend on it are worked out again from the recorded
 * hours (the nearly-full runs from the buckets of the range), as the server would.
 */
function deliverySaved(input: Record<string, Json>): Answer {
  const saved = {
    uplinkKbps: typeof input.uplinkKbps === 'number' ? input.uplinkKbps : null,
    servers: Object.fromEntries(
      Object.entries(obj(input.servers)).filter(([, v]) => typeof v === 'number'),
    ) as Record<string, number>,
  };
  const rate = (kbps: Json | undefined) => (typeof kbps === 'number' ? kbps : null);
  if (saved.uplinkKbps !== null && (saved.uplinkKbps < 1_000 || saved.uplinkKbps > 100_000_000))
    return { status: 400, body: { error: 'validation' } };
  const settings = answers.get('/api/delivery/settings');
  if (settings) answers.set('/api/delivery/settings', ok({ ...obj(settings.body), settings: saved }));
  for (const [key, answer] of answers) {
    if (!key.startsWith('/api/delivery?')) continue;
    const r = obj(answer.body);
    const scope = new URL(key, 'http://demo.invalid').searchParams.get('server');
    const ids = scope ? [scope] : list(r.servers).map((s) => String(obj(s).id));
    const uplink = uplinkFor(saved, ids);
    const load = obj(r.load);
    const peak = rate(load.peakKbps);
    const hoursOf = Number(r.bucketHours) || 1;
    const spells = uplink
      ? fullSpells(
          list(r.buckets).map((b) => ({
            hour: Math.round(Date.parse(String(obj(b).from)) / 3_600_000),
            kbps: rate(obj(b).load),
          })),
          uplink,
        ).map((s) => ({
          ...s,
          hours: s.hours * hoursOf,
          share: s.peakKbps / uplink,
          fromAt: new Date(s.from * 3_600_000).toISOString(),
        }))
      : [];
    answers.set(key, {
      ...answer,
      body: {
        ...r,
        uplink: { kbps: uplink, shared: saved.uplinkKbps },
        servers: list(r.servers).map((s) => ({
          ...obj(s),
          uplinkKbps: saved.servers[String(obj(s).id)] ?? null,
        })),
        load: {
          ...load,
          share: uplink && peak !== null ? peak / uplink : null,
          more: moreStreams(uplink, peak, rate(r.usualKbps)),
          nearFullHours: spells.reduce((n, s) => n + s.hours, 0),
          spells: spells as unknown as Json,
        },
      },
    });
  }
  return ok({ settings: saved as unknown as Json });
}

// ----------------------------------------------------------------- changes

function setRequestStatus(id: number, status: string) {
  // The filtered pages move the request too, so the counts and lists agree.
  const target = status === 'approved' ? 'processing' : status;
  let moved: Json = null;
  updateAll('/api/requests', (b) => {
    const page = obj(b);
    if (!Array.isArray(page.results)) return b;
    const hit = page.results.find((r) => obj(r).id === id);
    if (hit) moved = { ...obj(hit), status };
    return {
      ...page,
      results: page.results.map((r) => (obj(r).id === id ? { ...obj(r), status } : r)),
    };
  });
  if (!moved) return;
  // Discover shows the latest request for each quality, as the server does.
  const asked = obj(moved);
  const seen = { declined: 'declined', failed: 'failed', approved: 'processing' }[status];
  if (seen) {
    const key = asked.is4k ? 'status4k' : 'status';
    updateAll('/api/discover', (b) => {
      const mark = (item: Json) =>
        obj(item).tmdbId === asked.tmdbId && obj(item)[key] !== 'available'
          ? { ...obj(item), [key]: seen }
          : item;
      const page = obj(b);
      if (Array.isArray(page.results)) return { ...page, results: page.results.map(mark) };
      return mark(b);
    });
  }
  for (const [key, answer] of answers) {
    if (!key.startsWith('/api/requests')) continue;
    const filter = new URLSearchParams(key.split('?')[1] ?? '').get('status');
    if (!filter || filter === 'all') continue;
    const page = obj(answer.body);
    if (!Array.isArray(page.results)) continue;
    const has = page.results.some((r) => obj(r).id === id);
    if (has && filter !== target)
      answers.set(key, {
        ...answer,
        body: {
          ...page,
          results: page.results.filter((r) => obj(r).id !== id),
          total: Number(page.total) - 1,
        },
      });
    else if (!has && filter === target)
      answers.set(key, {
        ...answer,
        body: { ...page, results: [moved, ...page.results], total: Number(page.total) + 1 },
      });
  }
}

function setIssue(fp: string, change: (issue: Record<string, Json>) => Record<string, Json>): Json {
  let changed: Json = null;
  updateAll('/api/issues', (b) => {
    if (Array.isArray(b)) return b.map((i) => (obj(i).fingerprint === fp ? (changed = change(obj(i))) : i));
    return obj(b).fingerprint === fp ? (changed = change(obj(b))) : b;
  });
  return changed;
}

/**
 * After a mute or an unmute the overview and the map follow the issue list,
 * the way the server derives them: open, unmuted warnings and criticals.
 */
function syncIssueViews() {
  const now = Date.now();
  const issues = list(body('/api/issues?status=all')).map(obj);
  const muted = (i: Record<string, Json>) =>
    i.muted === true ||
    i.mutedForever === true ||
    (typeof i.mutedUntil === 'string' && Date.parse(i.mutedUntil) > now);
  const rank = (i: Record<string, Json>) => (obj(i.group).severity === 'critical' ? 0 : 1);
  const open = issues
    .filter((i) => i.status === 'open' && !muted(i))
    .sort((a, b) => rank(a) - rank(b) || String(a.fingerprint).localeCompare(String(b.fingerprint)));
  const attention = open.filter((i) => obj(i.group).severity !== 'info');
  const problems = new Map<string, { tone: Json; fingerprint: Json; title: Json }>();
  for (const i of attention) {
    const g = obj(i.group);
    const ids = list(g.instances)
      .map((r) => obj(r).id)
      .filter((id): id is string => typeof id === 'string');
    for (const id of ids)
      if (!problems.has(id))
        problems.set(id, { tone: g.severity!, fingerprint: i.fingerprint!, title: g.title! });
  }
  const overview = obj(body('/api/overview'));
  if (overview.issues) {
    const counts = { critical: 0, warning: 0, info: 0 } as Record<string, number>;
    for (const i of open)
      counts[String(obj(i.group).severity)] = (counts[String(obj(i.group).severity)] ?? 0) + 1;
    answers.set(
      '/api/overview',
      ok({
        ...overview,
        instances: list(overview.instances).map((x) => {
          const inst = obj(x);
          const p = problems.get(String(inst.id));
          return { ...inst, problem: p?.tone ?? null, problemTitle: p?.title ?? null };
        }),
        issues: {
          ...obj(overview.issues),
          counts,
          needsAttention: attention.slice(0, 6).map((i) => {
            const g = obj(i.group);
            return {
              fingerprint: i.fingerprint!,
              severity: g.severity!,
              origin: g.origin!,
              title: g.title!,
              affected: g.affected!,
            };
          }),
          wardarr: open.filter((i) => obj(i.group).origin === 'wardarr' && obj(i.group).severity !== 'info')
            .length,
          more: Math.max(0, attention.length - 6),
        },
      }),
    );
  }
  const topology = obj(body('/api/topology'));
  if (topology.nodes) {
    answers.set(
      '/api/topology',
      ok({
        ...topology,
        nodes: list(topology.nodes).map((x) => {
          const n = obj(x);
          if (n.type !== 'instance') return n;
          const p = problems.get(String(n.instanceId));
          const own = n.instanceStatus;
          const reachable = own === 'ok' || own === 'degraded';
          return {
            ...n,
            status: reachable ? (p?.tone ?? 'ok') : n.status!,
            problem: p?.tone ?? null,
            problemIssue: p?.fingerprint ?? null,
            problemTitle: p?.title ?? null,
          };
        }),
      }),
    );
  }
}

/** Backups in the demo: the slider, pins and deleting work in memory. */
function backupMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const overview = obj(body('/api/backups'));
  const backups = list(overview.backups).map(obj);
  // As on a server: the size in use is what the list holds.
  const save = (next: Record<string, Json>) => {
    const used = list(next.backups).reduce<number>((sum, b) => sum + Number(obj(b).size ?? 0), 0);
    const out = { ...next, storage: { ...obj(next.storage), usedBytes: used } };
    answers.set('/api/backups', ok(out));
    return ok(out);
  };
  if (path === '/api/backups/settings') {
    // A new level removes what it no longer keeps, and "updates only" plans no next run.
    const level = Number(input.level ?? overview.level ?? 2);
    const policy = retentionPolicy(level);
    const entries = backups.map((b) => ({
      id: String(b.id),
      kind: b.kind as BackupKind,
      createdAt: String(b.createdAt),
      pinned: b.pinned === true,
    }));
    const remove = new Set(planRetention(entries, policy, new Date()).remove);
    return save({
      ...overview,
      level,
      backups: backups.filter((b) => !remove.has(String(b.id))),
      nextRunAt:
        policy.intervalHours === null
          ? null
          : (overview.nextRunAt ?? new Date(Date.now() + policy.intervalHours * 3600_000).toISOString()),
    });
  }
  const item = path.match(/^\/api\/backups\/([^/]+)(?:\/(pin))?$/);
  if (item && method === 'DELETE') {
    const id = decodeURIComponent(item[1]!);
    save({ ...overview, backups: backups.filter((b) => b.id !== id) });
    return ok();
  }
  if (item?.[2] === 'pin') {
    const id = decodeURIComponent(item[1]!);
    save({ ...overview, backups: backups.map((b) => (b.id === id ? { ...b, pinned: !!input.pinned } : b)) });
    return ok();
  }
  // Making, uploading, exporting and restoring need a real server.
  return { status: 409, body: { error: 'demo' } };
}

/** One page out of a recorded list (`rows` names the array in the recording). */
function catalogPage(url: URL, key: string, rows: string): Answer {
  const all = obj(body(key));
  const offset = Number(url.searchParams.get('offset') ?? 0) || 0;
  const limit = Number(url.searchParams.get('limit') ?? 25) || 25;
  return ok({ ...all, [rows]: list(all[rows]).slice(offset, offset + limit) });
}

/** The groups of extra copies, those with a copy on one server when it is asked for, cut to a page. */
function catalogDuplicates(url: URL): Answer {
  const all = obj(body('/api/catalog/duplicates'));
  const server = url.searchParams.get('server');
  const groups = list(all.groups).filter(
    (g) => !server || list(obj(g).copies).some((c) => obj(c).instanceId === server),
  );
  const offset = Number(url.searchParams.get('offset') ?? 0) || 0;
  const limit = Number(url.searchParams.get('limit') ?? 25) || 25;
  return ok({ total: groups.length, groups: groups.slice(offset, offset + limit) });
}

/** The titles given up on, of one server when it is asked for, with the counts of what is shown. */
function catalogUnfinished(url: URL): Answer {
  const all = obj(body('/api/catalog/unfinished'));
  const server = url.searchParams.get('server');
  const titles = list(all.titles).filter((t) => !server || obj(t).instanceId === server);
  const offset = Number(url.searchParams.get('offset') ?? 0) || 0;
  const limit = Number(url.searchParams.get('limit') ?? 25) || 25;
  return ok({
    total: titles.length,
    several: titles.filter((t) => Number(obj(t).quitViewers) >= 2).length,
    plays: titles.reduce<number>((n, t) => n + Number(obj(t).quitPlays ?? 0), 0),
    titles: titles.slice(offset, offset + limit),
  });
}

/** What clearing the sure unplayed titles buys, as recorded for the period and the server. */
function catalogRunway(url: URL): Answer {
  const days = url.searchParams.get('days') ?? '180';
  const server = url.searchParams.get('server');
  const key = `/api/catalog/runway?days=${days}${server ? `&server=${server}` : ''}`;
  return answers.has(key) ? ok(body(key)) : ok(body(`/api/catalog/runway?days=${days}`));
}

/** The unplayed report for one period, of one server or all, cut to a page. */
function catalogStale(url: URL): Answer {
  const days = url.searchParams.get('days') ?? '180';
  const server = url.searchParams.get('server');
  const key = `/api/catalog/stale?days=${days}${server ? `&server=${server}` : ''}`;
  const none = { titles: 0, bytes: 0, unsized: 0 };
  return answers.has(key)
    ? catalogPage(url, key, 'titles')
    : ok({ days: Number(days), notes: [], total: 0, sure: none, likely: none, titles: [] });
}

const SORT_KEYS: Record<string, string> = {
  title: 'title',
  size: 'sizeBytes',
  added: 'addedAt',
  played: 'lastPlayedAt',
  year: 'year',
  quit: 'quit',
};

/** The title list: the recorded titles, filtered, sorted and paged the way the server does it. */
function catalogTitles(url: URL): Answer {
  const q = (name: string) => url.searchParams.get(name);
  const days = Number(q('days') ?? 180) || 180;
  const ids = (key: string) => new Set(list(obj(body(key)).titles).map((t) => obj(t).id));
  const stale = ids(`/api/catalog/stale?days=${days}`);
  const unfinishedList = list(obj(body('/api/catalog/unfinished')).titles).map((t) => obj(t).id);
  const unfinished = new Set(unfinishedList);
  const added = q('added');
  const ago = (d: number) => Date.now() - d * 86_400_000;
  const yearFrom = Number(q('yearFrom')) || null;
  const yearTo = Number(q('yearTo')) || null;
  const minBytes = Number(q('minBytes')) || null;
  const text = (q('q') ?? '').toLowerCase();
  const recent = Date.now() - days * 86_400_000;
  const rows = list(obj(body('/api/catalog/titles')).titles)
    .map(obj)
    .filter((t) => {
      if (q('server') && t.instanceId !== q('server')) return false;
      if (q('kind') && t.kind !== q('kind')) return false;
      if (q('library') && t.library !== q('library')) return false;
      const resolution = q('resolution');
      if (resolution && (resolution === 'unknown' ? t.resolution !== null : t.resolution !== resolution))
        return false;
      const codec = q('codec');
      if (codec && (codec === 'unknown' ? t.videoCodec !== null : t.videoCodec !== codec)) return false;
      const genre = q('genre');
      const genres = list(t.genres).map(String);
      if (genre && (genre === 'unknown' ? genres.length > 0 : !genres.includes(genre))) return false;
      if (yearFrom && !(typeof t.year === 'number' && t.year >= yearFrom)) return false;
      if (yearTo && !(typeof t.year === 'number' && t.year <= yearTo)) return false;
      if (minBytes && !(typeof t.sizeBytes === 'number' && t.sizeBytes >= minBytes)) return false;
      if (added) {
        const at = typeof t.addedAt === 'string' ? Date.parse(t.addedAt) : NaN;
        if (added === 'older' ? !(at <= ago(365)) : !(at > ago(Number(added)))) return false;
      }
      if (text && !String(t.title).toLowerCase().includes(text)) return false;
      const played = q('played');
      if (played === 'never') return t.lastPlayedAt === null && !t.playedElsewhere;
      if (played === 'recent') {
        const at = t.lastPlayedAt ?? obj(t.playedElsewhere ?? null).at ?? null;
        return at !== null && Date.parse(String(at)) > recent;
      }
      if (played === 'stale') return stale.has(t.id);
      if (played === 'unfinished') return unfinished.has(t.id);
      if (played === 'duplicate') return t.groupKey !== null;
      return true;
    });
  const key = SORT_KEYS[q('sort') ?? 'title'] ?? 'title';
  const sign = q('dir') === 'desc' ? -1 : 1;
  rows.sort((a, b) => {
    // The titles given up on keep the order of their report.
    const x = key === 'quit' ? unfinishedList.indexOf(a.id ?? null) * -1 : (a[key] ?? null);
    const y = key === 'quit' ? unfinishedList.indexOf(b.id ?? null) * -1 : (b[key] ?? null);
    // Titles without a value go last, whichever way the list runs.
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return (
      (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * sign
    );
  });
  const offset = Number(q('offset') ?? 0) || 0;
  const limit = Number(q('limit') ?? 25) || 25;
  return ok({ total: rows.length, titles: rows.slice(offset, offset + limit) });
}

/** API keys in the demo: made, revoked and removed in memory. A made key's secret is an invented one. */
function apiKeyMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const view = obj(body('/api/api-keys'));
  const keys = list(view.keys).map(obj);
  const save = (next: Json[]) => answers.set('/api/api-keys', ok({ ...view, keys: next }));
  if (path === '/api/api-keys' && method === 'POST') {
    // The demo makes up its keys, but no key of it comes from Math.random.
    const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    const days = Number(input.expiresInDays ?? 0);
    const key = {
      id,
      prefix: `wdr_${id}`,
      name: String(input.name ?? ''),
      scopes: list(input.scopes),
      ratePerMinute: Number(input.ratePerMinute ?? 60),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      expiresAt: days ? new Date(Date.now() + days * DAY).toISOString() : null,
      revokedAt: null,
      owner: 'admin',
    };
    save([key, ...keys]);
    return ok({ secret: `wdr_${id}_${'demo'.repeat(10)}abc`, key }, 201);
  }
  const item = path.match(/^\/api\/api-keys\/([^/]+)(\/revoke)?$/);
  if (item) {
    const id = decodeURIComponent(item[1]!);
    if (method === 'DELETE') save(keys.filter((k) => k.id !== id));
    else save(keys.map((k) => (k.id === id ? { ...k, revokedAt: new Date().toISOString() } : k)));
    return ok();
  }
  return notFound();
}

/** Recorded quality files, worst first, of one instance or all. */
function recordedQualityFiles(instance: string | null): Array<Record<string, Json>> {
  return list(obj(data.fixtures['/api/quality/files']?.body).files)
    .map(obj)
    .filter((f) => !instance || f.instanceId === instance);
}

function qualityFiles(url: URL): Answer {
  const tier = url.searchParams.get('tier');
  const offset = Number(url.searchParams.get('offset') ?? 0) || 0;
  const limit = Number(url.searchParams.get('limit') ?? 50) || 50;
  const files = recordedQualityFiles(url.searchParams.get('instance')).filter(
    (f) => !tier || f.tier === tier,
  );
  return ok({ total: files.length, files: files.slice(offset, offset + limit), reading: [] });
}

/** A search of the worst files: counts what the server would send, sends nothing. */
function qualitySearch(input: Record<string, Json>): Answer {
  const picked = recordedQualityFiles(typeof input.instance === 'string' ? input.instance : null)
    .filter((f) => (f.tier === 'upgrading' || f.tier === 'penalised') && f.target !== null)
    .slice(0, Number(input.count) || 0);
  const by = new Map<string, { instanceId: string; instanceName: string; files: number }>();
  for (const f of picked) {
    const id = String(f.instanceId);
    const entry = by.get(id) ?? { instanceId: id, instanceName: String(f.instanceName), files: 0 };
    entry.files++;
    by.set(id, entry);
  }
  return ok({
    files: picked.length,
    instances: [...by.values()].map((i) => ({ ...i, items: i.files, error: null })),
    reading: [],
  });
}

/** Download cleanup: modes, settings, ignore and remove change the recorded queue in memory. */
/** Rows as they were before Ignore, for Undo. */
const ignoredRows = new Map<string, Json>();

function cleanerMutation(id: string, action: string, input: Record<string, Json>): Answer {
  const view = obj(body('/api/cleaner'));
  let found: Record<string, Json> | null = null;
  const now = new Date();
  const instances = list(view.instances).map((x) => {
    const inst = obj(x);
    if (inst.instanceId !== id) return inst;
    const config = obj(inst.config);
    let next: Record<string, Json> = inst;
    if (action === 'settings') next = { ...inst, config: { ...config, ...input } };
    if (action === 'arm') next = { ...inst, config: { ...config, dryRun: false } };
    if (action === 'disarm') next = { ...inst, config: { ...config, dryRun: true } };
    if (action === 'run') {
      const every = typeof config.checkIntervalMinutes === 'number' ? config.checkIntervalMinutes : 5;
      next = {
        ...inst,
        lastRunAt: now.toISOString(),
        nextRunAt: new Date(now.getTime() + every * 60_000).toISOString(),
      };
    }
    if (action === 'downloads/ignore') {
      next = {
        ...inst,
        downloads: list(inst.downloads).map((y) => {
          const d = obj(y);
          if (d.key !== input.key) return d;
          // Undo brings the row back as it was, strikes and all.
          if (input.ignored) {
            ignoredRows.set(String(d.key), d);
            return {
              ...d,
              rule: 'ignored',
              strikes: 0,
              nextStrikeAt: null,
              waitUntil: null,
              action: { type: 'none' },
              reason: { key: 'cleaner.reason.ignored' },
            };
          }
          const before = ignoredRows.get(String(d.key));
          ignoredRows.delete(String(d.key));
          return (
            before ?? {
              ...d,
              rule: 'healthy',
              action: { type: 'none' },
              reason: { key: 'cleaner.reason.healthy' },
            }
          );
        }),
      };
    }
    if (action === 'downloads/remove') {
      next = { ...inst, downloads: list(inst.downloads).filter((y) => obj(y).key !== input.key) };
    }
    found = next;
    return next;
  });
  if (!found) return notFound();
  answers.set('/api/cleaner', ok({ ...view, instances }));
  return action === 'settings' || action === 'arm' || action === 'disarm'
    ? ok({ config: obj(obj(found).config) })
    : ok();
}

/** Connections added, changed and deleted in Settings stay so until a reload. */
function instanceMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const instances = list(body('/api/instances')).map(obj);
  // Secrets are never sent back, only whether one is stored.
  const fields = (given: Json | undefined, before: Json | undefined) => {
    const out: Record<string, Json> = { ...obj(before) };
    for (const [k, v] of Object.entries(obj(given)))
      out[k] = /key|token|password/i.test(k) ? { isSet: true } : v;
    return out;
  };
  if (method === 'POST') {
    const name = String(input.name ?? '');
    if (instances.some((i) => String(i.name).toLowerCase() === name.toLowerCase()))
      return { status: 409, body: { error: 'nameTaken' } };
    const instance = {
      id: `demo-instance-${Date.now()}`,
      adapter: input.adapter ?? 'sonarr',
      name,
      baseUrl: input.baseUrl ?? '',
      enabled: true,
      allowInsecureTls: input.allowInsecureTls === true,
      fields: fields(input.fields, {}),
      options: obj(input.options),
    };
    answers.set('/api/instances', ok([...instances, instance]));
    return ok(instance, 201);
  }
  const id = decodeURIComponent(path.split('/')[3] ?? '');
  const target = instances.find((i) => i.id === id);
  if (!target) return notFound();
  if (method === 'DELETE') {
    answers.set('/api/instances', ok(instances.filter((i) => i !== target)));
    return ok(null, 204);
  }
  const next: Record<string, Json> = { ...target };
  for (const k of ['name', 'baseUrl', 'enabled', 'allowInsecureTls', 'options'] as const)
    if (input[k] !== undefined) next[k] = input[k];
  next.fields = fields(input.fields, target.fields);
  answers.set('/api/instances', ok(instances.map((i) => (i === target ? next : i))));
  return ok(next);
}

/** Notification channels added, changed, deleted and tested stay so until a reload. */
function notificationMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const view = obj(body('/api/notifications'));
  const channels = list(view.channels).map(obj);
  const store = (next: Array<Record<string, Json>>) =>
    answers.set('/api/notifications', ok({ ...view, channels: next }));
  // Secrets are never sent back, only whether one is stored.
  const secrets = (given: Json | undefined, before: Json | undefined) => {
    const out: Record<string, Json> = { ...obj(before) };
    for (const [k, v] of Object.entries(obj(given))) if (v) out[k] = { isSet: true };
    return out;
  };
  const fields = (target: Record<string, Json>) => {
    const next: Record<string, Json> = { ...target };
    for (const k of ['name', 'kind', 'enabled', 'events', 'config'] as const)
      if (input[k] !== undefined) next[k] = input[k];
    next.secrets = secrets(input.secret, target.secrets);
    return next;
  };
  if (method === 'POST' && path === '/api/notifications') {
    const channel = fields({
      id: `demo-channel-${Date.now()}`,
      lastSentAt: null,
      lastError: null,
      secrets: {},
    });
    store([...channels, channel]);
    return ok(channel, 201);
  }
  const [, , , rawId, action] = path.split('/');
  const id = decodeURIComponent(rawId ?? '');
  const target = channels.find((c) => c.id === id);
  if (!target) return notFound();
  if (action === 'test') {
    // The demo sends nothing, but a test counts as sent, as it does on a server.
    store(
      channels.map((c) =>
        c === target ? { ...c, lastSentAt: new Date().toISOString(), lastError: null } : c,
      ),
    );
    return ok({ ok: true, error: null });
  }
  if (method === 'DELETE') {
    store(channels.filter((c) => c !== target));
    return ok(null, 204);
  }
  const next = fields(target);
  store(channels.map((c) => (c === target ? next : c)));
  return ok(next);
}

/** Who requests as whom in Seerr, changed in Settings → Users, stays so until a reload. */
function requestLinkMutation(path: string, input: Record<string, Json>): Answer {
  const view = obj(body('/api/requests/links'));
  const userId = decodeURIComponent(path.split('/')[4] ?? '');
  const external = list(view.external).map(obj);
  const users = list(view.users).map(obj);
  const user = users.find((u) => u.userId === userId);
  if (!user) return notFound();
  const chosen =
    typeof input.externalId === 'number' ? external.find((e) => e.id === input.externalId) : undefined;
  // Back to matching by name: the Seerr user with the same name, if there is one.
  const byName = external.find(
    (e) => String(e.name).toLowerCase() === String(user.displayName ?? user.username).toLowerCase(),
  );
  const link: Json = chosen
    ? { externalId: chosen.id ?? null, externalName: chosen.name ?? null, source: 'manual' }
    : byName
      ? { externalId: byName.id ?? null, externalName: byName.name ?? null, source: 'auto' }
      : { externalId: null, externalName: null, source: 'none' };
  answers.set(
    '/api/requests/links',
    ok({ ...view, users: users.map((u) => (u === user ? { ...u, link } : u)) }),
  );
  return ok({ link });
}

/** Users added, changed and deleted in Settings stay so until a reload. */
function userMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const users = list(body('/api/users')).map(obj);
  const id = decodeURIComponent(path.split('/')[3] ?? '');
  if (method === 'POST') {
    const username = String(input.username ?? '').toLowerCase();
    if (users.some((u) => u.username === username)) return { status: 409, body: { error: 'usernameTaken' } };
    const user = {
      id: `demo-user-${Date.now()}`,
      username,
      displayName: null,
      role: input.role === 'admin' ? 'admin' : 'user',
      disabled: false,
      createdAt: new Date().toISOString(),
    };
    answers.set('/api/users', ok([...users, user]));
    return ok(user, 201);
  }
  const target = users.find((u) => u.id === id);
  if (!target) return notFound();
  if (method === 'DELETE') {
    answers.set('/api/users', ok(users.filter((u) => u !== target)));
    return ok(null, 204);
  }
  const patch: Record<string, Json> = {};
  if (input.role === 'admin' || input.role === 'user') patch.role = input.role;
  if (typeof input.disabled === 'boolean') patch.disabled = input.disabled;
  const next = { ...target, ...patch };
  answers.set('/api/users', ok(users.map((u) => (u === target ? next : u))));
  return ok(next);
}

/** Privacy settings change in memory; files need a server. */
function privacyMutation(path: string, input: Record<string, Json>): Answer {
  if (path === '/api/privacy/settings') {
    const view = obj(body('/api/privacy'));
    const next = { ...view, settings: { ...obj(view.settings), ...input } };
    answers.set('/api/privacy', ok(next));
    return ok(next);
  }
  // The download switch changes in memory; nothing is downloaded.
  if (path === '/api/geo/download' || path === '/api/geo/download/run') {
    const view = obj(body('/api/privacy'));
    const geo = obj(view.geo);
    const setting = typeof input.enabled === 'boolean' ? input.enabled : obj(geo.download).setting === true;
    const next = {
      ...view,
      geo: { ...geo, download: { ...obj(geo.download), setting, enabled: setting } },
    };
    answers.set('/api/privacy', ok(next));
    return ok(next);
  }
  // The demo stores no player addresses, so a shorter time removes nothing.
  if (path === '/api/privacy/impact') return ok({ addresses: 0, places: 0 });
  // Honest about the kind of address; the demo has no database, so no place.
  if (path === '/api/geo/lookup') {
    const c = classifyAddress(String(input.address ?? ''));
    return ok({
      kind: c.kind,
      reason: c.reason,
      address: c.address ?? null,
      precision: 'none',
      countryCode: null,
      region: null,
      city: null,
      lat: null,
      lon: null,
      accuracyKm: null,
      asn: null,
      org: null,
      hosting: false,
      hostingBy: null,
    });
  }
  return { status: 409, body: { error: 'demo' } };
}

/**
 * History import in the demo: Start adds the previewed plays (to the coverage as well), Roll back takes them out again
 * and Discard forgets an import. Reading a server's record, uploading a file and changing names need a real server.
 */
function importMutation(method: string, path: string): Answer {
  if (method === 'POST' && path === '/api/history-import/discard-failed') {
    const view = obj(body('/api/history-import'));
    const jobs = list(view.imports).map(obj);
    const keep = jobs.filter((j) => !(j.status === 'failed' && Number(j.added ?? 0) === 0));
    answers.set('/api/history-import', ok({ ...view, imports: keep }));
    return ok({ removed: jobs.length - keep.length });
  }
  const hit = /^\/api\/history-import\/(\d+)(?:\/(start|rollback))?$/.exec(path);
  if (!hit) return { status: 409, body: { error: 'demo' } };
  const id = Number(hit[1]);
  const view = obj(body('/api/history-import'));
  const jobs = list(view.imports).map(obj);
  const job = jobs.find((j) => j.id === id);
  if (!job) return notFound();
  const detail = obj(body(`/api/history-import/${id}`));
  const store = (next: Record<string, Json> | null) => {
    answers.set(
      '/api/history-import',
      ok({
        ...view,
        imports: next
          ? jobs.map((j) => (j.id === id ? { ...j, ...next } : j))
          : jobs.filter((j) => j.id !== id),
      }),
    );
    if (next) answers.set(`/api/history-import/${id}`, ok({ ...detail, ...next }));
  };
  // Coverage follows: the previewed months of new plays join the imported ones, or leave them.
  const months = (sign: 1 | -1) => {
    const cover = obj(body('/api/history-import/coverage'));
    const fresh = obj(obj(job.preview).months);
    const rows = new Map(list(cover.months).map((m) => [String(obj(m).month), { ...obj(m) }]));
    let moved = 0;
    for (const [month, pair] of Object.entries(fresh)) {
      const n = Number(list(pair)[0] ?? 0);
      const row = rows.get(month) ?? { month, recorded: 0, imported: 0 };
      row.imported = Math.max(0, Number(row.imported) + sign * n);
      moved += n;
      rows.set(month, row);
    }
    const all = [...rows.values()]
      .filter((m) => Number(m.recorded) + Number(m.imported) > 0)
      .sort((a, b) => String(a.month).localeCompare(String(b.month)));
    answers.set(
      '/api/history-import/coverage',
      ok({ ...cover, months: all, imported: Number(cover.imported) + sign * moved }),
    );
  };
  const preview = obj(job.preview);
  const fresh = Math.max(0, Number(preview.plays ?? 0) - Number(preview.duplicates ?? 0));
  if (hit[2] === 'start' && (job.status === 'ready' || job.status === 'paused')) {
    months(1);
    store({
      status: 'done',
      added: fresh,
      duplicates: Number(preview.duplicates ?? 0),
      cursor: Number(job.total ?? 0),
      finishedAt: new Date().toISOString(),
    });
    return ok({ ...job, status: 'done' });
  }
  if (hit[2] === 'rollback' && job.status === 'done') {
    months(-1);
    store({ status: 'rolledBack', finishedAt: new Date().toISOString() });
    return ok({ ...job, status: 'rolledBack' });
  }
  if (
    !hit[2] &&
    method === 'DELETE' &&
    ['ready', 'failed', 'rolledBack', 'setup'].includes(String(job.status))
  ) {
    store(null);
    return ok();
  }
  return { status: 409, body: { error: 'demo' } };
}

/** The home page's line under Now playing follows what pause while streaming holds. */
function holdingOnHome(targets: Json[]) {
  const holding = targets
    .map(obj)
    .filter((t) => t.status === 'holding' || t.status === 'waiting')
    .map((t): Json => ({ name: t.name ?? '', adapter: t.adapter ?? '' }));
  const overview = obj(body('/api/overview'));
  answers.set('/api/overview', ok({ ...overview, streamPause: { holding } }));
}

/**
 * A message or an ended stream, in memory: the action joins the log, and an
 * ended stream leaves the live view and Home, as it would after the next read.
 */
function streamAction(
  instanceId: string,
  sessionId: string,
  action: string,
  input: Record<string, Json>,
): Answer {
  const live = obj(body('/api/streams/live'));
  const session = list(live.sessions)
    .map(obj)
    .find((s) => s.instanceId === instanceId && s.id === sessionId);
  if (!session) return { status: 409, body: { error: 'sessionGone' } };
  if (
    session.title !== input.expectedTitle ||
    (session.subtitle ?? null) !== (input.expectedSubtitle ?? null) ||
    session.user !== input.expectedUser
  )
    return { status: 409, body: { error: 'sessionChanged' } };
  const raw = action === 'message' ? input.text : input.reason;
  const text = raw === undefined || raw === '' ? null : cleanMessage(raw);
  if (input.confirm !== true) return { status: 400, body: { error: 'invalidInput' } };
  if (typeof raw === 'string' && raw !== '' && text === null)
    return { status: 400, body: { error: 'invalidText' } };
  if (action === 'message' && text === null) return { status: 400, body: { error: 'invalidText' } };
  const actions = list(live.actions).map(obj);
  const entry: Json = {
    id: Math.max(0, ...actions.map((a) => Number(a.id))) + 1,
    at: new Date().toISOString(),
    actor: 'Demo Admin',
    instanceName: session.instanceName ?? '',
    action,
    viewer: session.user ?? '',
    title: session.title ?? '',
    text,
    result: 'sent',
    error: null,
    partial: false,
  };
  const ends = action === 'end';
  const sessions = list(live.sessions).filter((s) => !(ends && obj(s) === session));
  const servers = list(live.servers).map((s) =>
    obj(s).id === instanceId && ends ? { ...obj(s), streams: Math.max(0, Number(obj(s).streams) - 1) } : s,
  );
  answers.set(
    '/api/streams/live',
    ok({ ...live, sessions, servers, actions: [entry, ...actions].slice(0, 10) }),
  );
  if (ends) {
    const overview = obj(body('/api/overview'));
    const streams = list(overview.streams).filter(
      (s) => !(obj(s).instanceId === instanceId && obj(s).id === sessionId),
    );
    answers.set(
      '/api/overview',
      ok({ ...overview, streams, stats: { ...obj(overview.stats), activeStreams: streams.length } }),
    );
  }
  return ok({ ok: true });
}

async function mutate(method: string, path: string, init: RequestInit | undefined): Promise<Answer> {
  const input = obj(typeof init?.body === 'string' ? (JSON.parse(init.body) as Json) : null);
  // A test of a saved connection answers with that connection's own version.
  if (path === '/api/instances/test' && typeof input.instanceId === 'string') {
    const health = list(obj(body('/api/overview')).instances)
      .map(obj)
      .find((i) => i.id === input.instanceId);
    if (health?.version) return ok({ ok: true, version: health.version, variant: null });
  }
  const recorded = recordedMutations[`${method} ${path}`];
  if (recorded) return recorded;

  if (path === '/api/auth/logout') return ok(null, 204);
  const control = /^\/api\/streams\/sessions\/([^/]+)\/([^/]+)\/(message|end)$/.exec(path);
  if (control)
    return streamAction(decodeURIComponent(control[1]!), decodeURIComponent(control[2]!), control[3]!, input);
  if (path === '/api/quality/search') return qualitySearch(input);
  // A made-up link: the demo has no server that could answer it.
  if (path === '/api/calendar/feed') {
    if (method === 'DELETE') {
      answers.set('/api/calendar/feed', ok({ feed: null }));
      return ok(null, 204);
    }
    const feed = { id: 'demo-feed', createdAt: new Date().toISOString(), lastUsedAt: null };
    answers.set('/api/calendar/feed', ok({ feed }));
    return ok({ feed, path: `/api/calendar/ical/${'demo'.repeat(10)}abc.ics`, url: null }, 201);
  }
  // A made-up webhook address too: no media server could call the demo.
  const hook = /^\/api\/instances\/([^/]+)\/webhook$/.exec(path);
  if (hook) {
    const id = decodeURIComponent(hook[1]!);
    const webhook =
      method === 'DELETE'
        ? { isSet: false, createdAt: null }
        : { isSet: true, createdAt: new Date().toISOString() };
    answers.set(
      '/api/instances',
      ok(list(body('/api/instances')).map((i) => (obj(i).id === id ? { ...obj(i), webhook } : i))),
    );
    if (method === 'DELETE') return ok(null, 204);
    return ok({ webhook, path: `/api/hooks/media/${id}/${'demo'.repeat(10)}abc`, url: null }, 201);
  }
  if (path === '/api/auth/me/preferences') {
    const me = obj(body('/api/auth/me'));
    const user = obj(me.user);
    const next = { ...me, user: { ...user, preferences: { ...obj(user.preferences), ...input } } };
    answers.set('/api/auth/me', ok(next));
    return ok(next.user.preferences);
  }

  if (path.startsWith('/api/history-import')) return importMutation(method, path);
  if (path.startsWith('/api/people')) return peopleMutation(method, path, input);
  if (path.startsWith('/api/signals')) return signalsMutation(method, path, input);
  if (path.startsWith('/api/standing')) return standingMutation(method, path, input);
  if (path.startsWith('/api/automations')) return automationsMutation(method, path, input);
  if (path.startsWith('/api/violations')) return logMutation(method, path, input);
  if (path.startsWith('/api/backups')) return backupMutation(method, path, input);
  if (path.startsWith('/api/api-keys')) return apiKeyMutation(method, path, input);
  if (path.startsWith('/api/privacy') || path.startsWith('/api/geo/')) return privacyMutation(path, input);
  if (path.startsWith('/api/notifications')) return notificationMutation(method, path, input);
  if (path.startsWith('/api/requests/links/')) return requestLinkMutation(path, input);
  if (path.startsWith('/api/users')) return userMutation(method, path, input);
  if (/^\/api\/instances(\/[^/]+)?$/.test(path)) return instanceMutation(method, path, input);

  const cleaner = path.match(
    /^\/api\/cleaner\/([^/]+)\/(settings|arm|disarm|run|downloads\/ignore|downloads\/remove)$/,
  );
  if (cleaner) return cleanerMutation(decodeURIComponent(cleaner[1]!), cleaner[2]!, input);

  const trash = path.match(/^\/api\/trash\/instances\/([^/]+)\/(template|guard|check|resume)$/);
  if (trash) return trashMutation(decodeURIComponent(trash[1]!), trash[2]!, input);
  const trashSyncPath = path.match(/^\/api\/trash\/instances\/([^/]+)\/sync$/);
  if (trashSyncPath) return trashSync(decodeURIComponent(trashSyncPath[1]!), input);
  const releaseTest = path.match(/^\/api\/trash\/instances\/([^/]+)\/release-test$/);
  if (releaseTest) return trashReleaseTest(String(input.title ?? ''));
  if (path === '/api/trash/guide/refresh') {
    const view = obj(body('/api/trash'));
    answers.set(
      '/api/trash',
      ok({ ...view, guide: { ...obj(view.guide), checkedAt: new Date().toISOString() } }),
    );
    return ok({ changed: false });
  }
  if (path === '/api/trash/settings') {
    const view = obj(body('/api/trash'));
    const settings = { ...obj(view.settings), ...input };
    answers.set('/api/trash', ok({ ...view, settings }));
    return ok({ settings });
  }

  const hunting = path.match(/^\/api\/hunting\/([^/]+)\/(settings|run|search|exclude|include)$/);
  if (hunting) return huntingMutation(decodeURIComponent(hunting[1]!), hunting[2]!, input);

  // The priority watchdog: settings change in memory, a run shows the recorded preview.
  if (path === '/api/indexer-insights/priorities') {
    const view = obj(body(path));
    const next = { ...view, config: { ...obj(view.config), ...input } };
    answers.set(path, ok(next));
    return ok(next);
  }
  // Storage warning levels: saved in memory, every range shows them.
  if (path === '/api/storage/settings') {
    updateAll('/api/storage?', (b) => ({ ...obj(b), settings: { ...obj(obj(b).settings), ...input } }));
    return ok({ ok: true });
  }
  // The gatekeeper: settings change in memory, and switched-on services count as written.
  if (path === '/api/gatekeeper/settings') {
    let config: Json = null;
    updateAll('/api/gatekeeper?', (b) => {
      const view = obj(b);
      config = { ...obj(view.config), ...input };
      const targets = list(view.targets).map((x) => {
        const t = obj(x);
        const enabled = obj(obj(config).targets)[String(t.instanceId)] === true;
        // The demo pretends the write worked: a switched-on service has the list, a switched-off one not.
        const sync = !enabled ? 'off' : t.sync === 'off' ? 'inSync' : (t.sync ?? null);
        return { ...t, enabled, sync };
      });
      return { ...view, configured: true, config, targets };
    });
    return ok({ config });
  }
  if (path === '/api/gatekeeper/redownload') {
    let check: Json = null;
    updateAll('/api/gatekeeper?', (b) => {
      const view = obj(b);
      const redownload = list(view.redownload).map((x) => {
        const c = obj(x);
        if (c.instanceId !== input.instanceId) return c;
        check = { ...c, redownload: true };
        return check;
      });
      return { ...view, redownload };
    });
    return check ? ok({ check }) : notFound();
  }
  if (path === '/api/delivery/settings') return deliverySaved(input as Record<string, Json>);
  // Pause while streaming: settings change in memory; a connection switched
  // off lets go, "Resume now" gives everything back for this playback.
  if (path === '/api/stream-pause/settings') {
    const view = obj(body('/api/stream-pause'));
    const config = obj(input as Json);
    const rules = obj(config.targets);
    const on = config.enabled === true;
    const targets = list(view.targets).map((x): Json => {
      const t = obj(x);
      const rule = obj(rules[String(t.instanceId)]);
      const active = on && rule.enabled === true;
      if (active) return { ...t, rule, status: t.status === 'off' ? 'idle' : (t.status ?? 'idle') };
      return { ...t, rule, status: 'off', held: null, since: null, resumesAt: null, yieldReason: null };
    });
    answers.set('/api/stream-pause', ok({ ...view, configured: true, config, targets }));
    holdingOnHome(targets);
    return ok({ config });
  }
  if (path === '/api/stream-pause/resume') {
    const view = obj(body('/api/stream-pause'));
    const targets = list(view.targets).map((x): Json => {
      const t = obj(x);
      return t.status === 'holding' || t.status === 'waiting'
        ? { ...t, status: 'yielded', held: null, since: null, resumesAt: null, yieldReason: 'resumedByHand' }
        : t;
    });
    answers.set('/api/stream-pause', ok({ ...view, targets }));
    holdingOnHome(targets);
    return ok({ ok: true });
  }
  // A run works on the plan shown: a preview logs it, setting writes it.
  if (path === '/api/indexer-insights/priorities/run') {
    const view = obj(body('/api/indexer-insights/priorities'));
    const config = obj(view.config);
    const apply = config.enabled === true && config.mode === 'apply';
    const writes = (x: Json) =>
      obj(x).reason === 'change' && (obj(x).target === 'prowlarr' || config.includeApps === true);
    const changes = list(view.items).filter(writes);
    const at = new Date().toISOString();
    const run = {
      at,
      trigger: 'manual',
      mode: apply ? 'apply' : 'preview',
      changed: changes.length,
      failed: 0,
    };
    const log = changes.map((x) => {
      const i = obj(x);
      return {
        at,
        target: i.target,
        instanceId: i.instanceId,
        instanceName: i.instanceName,
        indexerId: i.indexerId,
        indexerName: i.indexerName,
        from: i.current ?? null,
        to: i.planned ?? null,
        score: i.score ?? null,
        preview: !apply,
        error: null,
      };
    });
    const items: Json[] = list(view.items).map((x) => {
      const i = obj(x);
      return apply && writes(x) ? { ...i, current: i.planned ?? null, reason: 'same' } : i;
    });
    const next: Json = { ...view, items, lastRun: run, log: [...(log as Json[]), ...list(view.log)] };
    answers.set('/api/indexer-insights/priorities', ok(next));
    return ok({ run, view: next });
  }

  const issue = path.match(/^\/api\/issues\/([^/]+)\/(mute|unmute|recheck)$/);
  if (issue) {
    const fp = decodeURIComponent(issue[1]!);
    const action = issue[2];
    const minutes = typeof input.minutes === 'number' ? input.minutes : null;
    const until = minutes ? new Date(Date.now() + minutes * 60_000).toISOString() : null;
    const changed = setIssue(fp, (i) =>
      action === 'recheck'
        ? i
        : action === 'mute'
          ? { ...i, muted: true, mutedUntil: until, mutedForever: !until }
          : { ...i, muted: false, mutedUntil: null, mutedForever: false },
    );
    if (action !== 'recheck') syncIssueViews();
    return changed ? ok(changed) : notFound();
  }

  const request = path.match(/^\/api\/requests\/[^/]+\/(\d+)\/(approve|decline|retry)$/);
  if (request) {
    const status = { approve: 'approved', decline: 'declined', retry: 'approved' }[request[2]!]!;
    setRequestStatus(Number(request[1]), status);
    return ok();
  }

  if (path === '/api/requests' && method === 'POST') {
    const tmdbId = input.tmdbId;
    const key = input.is4k ? 'status4k' : 'status';
    updateAll('/api/discover', (b) => {
      const mark = (item: Json) =>
        obj(item).tmdbId === tmdbId ? { ...obj(item), [key]: 'requested' } : item;
      const page = obj(b);
      if (Array.isArray(page.results)) return { ...page, results: page.results.map(mark) };
      return mark(b);
    });
    return ok({ ok: true }, 201);
  }

  return ok();
}

// ----------------------------------------------------------- installation

class DemoEventSource {
  readonly url: string;
  readyState = 1;
  onmessage = null;
  onerror = null;
  onopen = null;
  constructor(url: string | URL) {
    this.url = String(url);
  }
  addEventListener() {}
  removeEventListener() {}
  close() {
    this.readyState = 2;
  }
}

/** Profile sync in memory: template and guard change, a check marks the instance checked. */
/** A rough parse of the release name, so the release test answers like the real one. */
function trashReleaseTest(title: string): Answer {
  const res = title.match(/(2160|1080|720|480)p/i)?.[1];
  const source = /remux/i.test(title)
    ? 'Remux'
    : /blu-?ray/i.test(title)
      ? 'Bluray'
      : /web-?dl|webrip|\bweb\b/i.test(title)
        ? 'WEB'
        : null;
  const quality = res ? [source, `${res}p`].filter(Boolean).join('-') : null;
  const group = title.match(/-([A-Za-z0-9]+)(?:\.[a-z0-9]{2,4})?$/)?.[1] ?? null;
  const formats = [/x265|hevc/i.test(title) ? { id: 1, name: 'x265 (HD)', score: -10000 } : null].filter(
    (f): f is { id: number; name: string; score: number } => f !== null,
  );
  const total = formats.reduce((sum, f) => sum + f.score, 0);
  return ok({
    parsed: { title, quality, languages: ['English'], releaseGroup: group, customFormats: formats },
    profiles: [
      {
        id: 1,
        name: 'HD Bluray + WEB',
        managed: true,
        total,
        accepted: quality !== null && total >= 0,
        meetsCutoff: res === '1080' && source === 'Bluray',
        formats,
      },
    ],
  });
}

function trashMutation(id: string, action: string, input: Record<string, Json>): Answer {
  const view = obj(body('/api/trash'));
  const instances = list(view.instances).map(obj);
  const inst = instances.find((i) => i.id === id);
  if (!inst) return notFound();
  const now = new Date().toISOString();
  let next: Record<string, Json> = inst;
  if (action === 'template') {
    const templateId = input.templateId ?? null;
    next = {
      ...inst,
      templateId,
      neverSynced: templateId !== null && templateId !== inst.templateId ? true : (inst.neverSynced ?? null),
    };
    if (templateId === null) next = { ...next, neverSynced: false };
  } else if (action === 'guard') {
    next = { ...inst, guardMode: input.mode ?? inst.guardMode ?? null };
  } else if (action === 'check') {
    next = { ...inst, state: { ...obj(inst.state), checkedAt: now } };
  } else if (action === 'resume') {
    next = { ...inst, state: { ...obj(inst.state), pause: null } };
  }
  answers.set('/api/trash', ok({ ...view, instances: instances.map((i) => (i === inst ? next : i)) }));
  return ok();
}

/**
 * A sync in memory, like the server's: the preview's changes count as written,
 * a history entry with a backup is noted, and the connection then matches its
 * template, so the card and a new preview say so.
 */
function trashSync(id: string, input: Record<string, Json>): Answer {
  const view = obj(body('/api/trash'));
  const instances = list(view.instances).map(obj);
  const inst = instances.find((i) => i.id === id);
  const previewKey = `/api/trash/instances/${encodeURIComponent(id)}/preview`;
  const preview = obj(body(previewKey));
  if (!inst || !preview.plan) return notFound();
  const plan = obj(preview.plan);
  const counts = obj(plan.counts);
  const removals = input.removals === true;
  const objects = list(plan.objects).map(obj);
  const written = objects.filter(
    (o) => o.action === 'create' || o.action === 'update' || (removals && o.action === 'remove'),
  );
  const now = new Date().toISOString();
  const entry = {
    id: `demo-sync-${Date.now()}`,
    instanceId: id,
    templateName: inst.templateName ?? null,
    at: now,
    actor: 'demo',
    kind: 'sync',
    status: 'ok',
    summary: {
      counts: {
        create: Number(counts.create ?? 0),
        update: Number(counts.update ?? 0),
        unchanged: Number(counts.unchanged ?? 0),
        remove: removals ? Number(counts.remove ?? 0) : 0,
        fields: written.reduce((n, o) => n + list(o.changes).length, 0),
      },
      objects: written.map((o) => ({
        kind: o.kind ?? null,
        label: o.label ?? null,
        action: o.action ?? null,
        fields: list(o.changes).length,
      })),
      warnings: [],
    },
    error: null,
    rolledBackAt: null,
    instanceName: inst.name ?? null,
    hasBackup: true,
  };
  const historyKey = '/api/trash/history?limit=100';
  const history = obj(body(historyKey));
  answers.set(historyKey, ok({ ...history, entries: [entry, ...list(history.entries)] }));
  // What was written now matches: the preview shows every object unchanged.
  const kept = objects.filter((o) => o.action !== 'remove' || removals);
  answers.set(
    previewKey,
    ok({
      ...preview,
      neverSynced: false,
      plan: {
        ...plan,
        warnings: [],
        objects: kept.map((o) => ({ ...o, action: 'unchanged', changes: [] })),
        counts: {
          create: 0,
          update: 0,
          remove: removals ? 0 : Number(counts.remove ?? 0),
          unchanged: kept.length,
          fields: 0,
        },
      },
    }),
  );
  const state = obj(inst.state);
  const next = {
    ...inst,
    neverSynced: false,
    lastSyncAt: now,
    state: {
      ...state,
      checkedAt: now,
      counts: { guide: 0, local: 0, initial: 0 },
      lastSync: { at: now, status: 'ok', historyId: entry.id, error: null },
    },
  };
  answers.set('/api/trash', ok({ ...view, instances: instances.map((i) => (i === inst ? next : i)) }));
  return ok({ entry });
}

// The paces of auto search, as the server knows them.
const HUNT_PACES: Record<string, { missing: Json; cutoff: Json }> = {
  off: { missing: { count: 0, everyMinutes: 60 }, cutoff: { count: 0, everyMinutes: 60 } },
  gentle: { missing: { count: 1, everyMinutes: 60 }, cutoff: { count: 1, everyMinutes: 240 } },
  normal: { missing: { count: 2, everyMinutes: 60 }, cutoff: { count: 1, everyMinutes: 120 } },
  fast: { missing: { count: 5, everyMinutes: 60 }, cutoff: { count: 1, everyMinutes: 60 } },
};

/** Auto search in memory: the pace and settings change, Search now notes the titles as searched. */
function huntingMutation(id: string, action: string, input: Record<string, Json>): Answer {
  const view = obj(body('/api/hunting'));
  const instances = list(view.instances).map(obj);
  const inst = instances.find((i) => i.instanceId === id);
  if (!inst) return notFound();
  const now = new Date().toISOString();
  const lists = obj(inst.lists);
  const search = (c: Record<string, Json>, manual: boolean): Json => ({
    id: Math.floor(Math.random() * 1e9),
    key: c.key ?? null,
    title: c.title ?? null,
    list: c.list ?? null,
    reason: manual ? { key: 'hunting.reason.manual' } : (c.reason ?? null),
    at: now,
    manual,
    result: 'pending',
  });
  let next: Record<string, Json> = inst;
  if (action === 'settings') {
    const pace = typeof input.pace === 'string' ? input.pace : null;
    const rates = pace && HUNT_PACES[pace] ? HUNT_PACES[pace] : {};
    const config = { ...obj(inst.config), ...input, ...rates } as Record<string, Json>;
    // Like the server: a rate changed by hand makes the pace custom.
    if (!pace && (input.missing || input.cutoff)) config.pace = 'custom';
    const off = obj(config.missing).count === 0 && obj(config.cutoff).count === 0;
    const paceLists = Object.fromEntries(
      ['missing', 'cutoff'].map((l) => [
        l,
        { ...obj(lists[l]), rate: config[l] ?? obj(lists[l]).rate ?? null },
      ]),
    ) as Json;
    next = {
      ...inst,
      config,
      lists: paceLists,
      pause: off ? { kind: 'off', reason: { key: 'hunting.pause.off' } } : null,
    };
  } else if (action === 'run') {
    // A run searches the first titles of each list at its pace.
    const picked: Record<string, Json>[] = [];
    const after = Object.fromEntries(
      ['missing', 'cutoff'].map((l) => {
        const entry = obj(lists[l]);
        const count = Number(obj(entry.rate).count ?? 0);
        const upcoming = list(entry.upcoming).map(obj);
        picked.push(...upcoming.slice(0, count));
        return [l, { ...entry, lastRunAt: now, upcoming: upcoming.slice(count) }];
      }),
    );
    next = {
      ...inst,
      lists: after,
      searches: [...picked.map((c) => search(c, false)), ...list(inst.searches)],
      budget: { ...obj(inst.budget), left: Math.max(0, Number(obj(inst.budget).left ?? 0) - picked.length) },
    };
    next = withSearchCount(next);
    answers.set('/api/hunting', ok({ ...view, instances: instances.map((i) => (i === inst ? next : i)) }));
    return ok({ ok: true, searched: picked.length });
  } else if (action === 'search' || action === 'exclude') {
    let found: Record<string, Json> | null = null;
    const after = Object.fromEntries(
      ['missing', 'cutoff'].map((l) => {
        const entry = obj(lists[l]);
        const upcoming = list(entry.upcoming).map(obj);
        const hit = upcoming.find((c) => c.key === input.key);
        if (hit) found = hit;
        return [l, { ...entry, upcoming: upcoming.filter((c) => c.key !== input.key) }];
      }),
    ) as Json;
    if (!found) return notFound();
    next =
      action === 'search'
        ? { ...inst, lists: after, searches: [search(found, true), ...list(inst.searches)] }
        : {
            ...inst,
            lists: after,
            exclusions: [
              ...list(inst.exclusions),
              { key: input.key ?? null, title: input.title ?? obj(found).title ?? null },
            ],
          };
  } else if (action === 'include') {
    next = { ...inst, exclusions: list(inst.exclusions).filter((e) => obj(e).key !== input.key) };
  }
  next = withSearchCount(next);
  answers.set('/api/hunting', ok({ ...view, instances: instances.map((i) => (i === inst ? next : i)) }));
  return ok();
}

/** The 30-day count of searches follows the list, as on the server. */
function withSearchCount(inst: Record<string, Json>): Record<string, Json> {
  return { ...inst, stats: { ...obj(inst.stats), searches: list(inst.searches).length } };
}

function banner() {
  const bar = document.createElement('div');
  bar.setAttribute('role', 'note');
  bar.style.cssText =
    'display:flex;flex-wrap:wrap;justify-content:center;gap:4px 12px;padding:6px 16px;font:500 13px/1.4 system-ui,sans-serif;' +
    'background:var(--accent);color:var(--accent-contrast);text-align:center';
  const text = document.createElement('span');
  text.textContent = 'Demo with invented services and public-domain films. Changes last until you reload.';
  const link = document.createElement('a');
  link.href = 'https://github.com/MKI002/wardarr-app';
  link.textContent = 'Wardarr on GitHub';
  link.style.cssText = 'color:inherit;text-decoration:underline;text-underline-offset:2px';
  bar.append(text, link);
  document.body.prepend(bar);
}

// ------------------------------------------------------------------ people

const peopleLog = new Map<number, Map<string, Answer>>();
const MARKS = '/api/people/marks';
const peopleKeys = () =>
  [...answers.keys()].filter(
    (k) => k.startsWith('/api/people') && k !== '/api/people/changes' && k !== MARKS,
  );
/** The suggestion each "not the same person" hid, and the change that said it, so both can come back. */
const hiddenSuggestions = new Map<string, Json>();
const markOf = new Map<number, string>();
const withoutMark = (pairs: string) => {
  const rest = list(obj(body(MARKS)).marks).filter((m) => JSON.stringify([obj(m).pair]) !== pairs);
  answers.set(MARKS, ok({ marks: rest }));
};
const isPersonPage = (k: string) => /^\/api\/people\/\d+\?/.test(k);

/**
 * Merging, "not the same person", renaming, linking a Seerr user and undo,
 * made to every recorded answer of the People page. Undo puts back what was
 * there before that change, and drops later changes with it: the demo keeps
 * no more history than that. Taking an account out needs a real server.
 */
function peopleMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const num = (v: Json | undefined) => Number(v);
  const changesKey = '/api/people/changes';
  const changes = list(obj(body(changesKey)).changes).map(obj);
  const nextId = Math.max(0, ...changes.map((c) => num(c.id))) + 1;
  const sum = (a: Json | undefined, b: Json | undefined) => num(a) + num(b);
  const record = (kind: string, names: string[], apply: () => void): Answer => {
    peopleLog.set(nextId, new Map(peopleKeys().map((k) => [k, answers.get(k)!])));
    apply();
    const entry: Json = { id: nextId, at: new Date().toISOString(), kind, names, undoneAt: null };
    answers.set(changesKey, ok({ changes: [entry, ...changes] }));
    return ok({ change: { id: nextId } });
  };
  const edit = (change: (key: string, b: Record<string, Json>) => unknown) => {
    for (const k of peopleKeys()) answers.set(k, ok(change(k, obj(body(k))) as Json));
  };

  const undo = /^\/api\/people\/changes\/(\d+)\/undo$/.exec(path);
  if (undo) {
    const id = Number(undo[1]);
    const before = peopleLog.get(id);
    const entry = changes.find((c) => num(c.id) === id);
    if (!before || !entry || entry.undoneAt) return { status: 409, body: { error: 'alreadyUndone' } };
    for (const k of peopleKeys()) answers.delete(k);
    for (const [k, v] of before) answers.set(k, v);
    const earlier = changes.filter((c) => num(c.id) < id);
    answers.set(changesKey, ok({ changes: [{ ...entry, undoneAt: new Date().toISOString() }, ...earlier] }));
    for (const later of [...peopleLog.keys()]) if (later >= id) peopleLog.delete(later);
    const marked = markOf.get(id);
    if (marked) {
      withoutMark(marked);
      hiddenSuggestions.delete(marked);
      markOf.delete(id);
    }
    return ok();
  }

  // A pair taken off the list of those kept apart is suggested again.
  if (path === '/api/people/marks/remove') {
    const pair = JSON.stringify([input.pair]);
    withoutMark(pair);
    const back = hiddenSuggestions.get(pair);
    if (back) {
      hiddenSuggestions.delete(pair);
      for (const [id, key] of [...markOf]) if (key === pair) markOf.delete(id);
      const at = '/api/people/suggestions';
      answers.set(at, ok({ suggestions: [back, ...list(obj(body(at)).suggestions)] }));
    }
    return ok();
  }

  if (path === '/api/people/merge') {
    const [into, from] = [num(input.into), num(input.from)];
    const people = list(obj(body('/api/people?days=30')).people).map(obj);
    const names = [
      String(people.find((p) => num(p.id) === into)?.name ?? ''),
      String(people.find((p) => num(p.id) === from)?.name ?? ''),
    ];
    standingMerge(into, from);
    return record('merge', names, () => {
      const pages = new Map(
        peopleKeys()
          .filter(isPersonPage)
          .map((k) => [k, obj(body(k))]),
      );
      edit((key, b) => {
        if (key === '/api/people/suggestions')
          return {
            suggestions: list(b.suggestions).filter((x) => {
              const [l, r] = [obj(obj(x).left).id, obj(obj(x).right).id];
              return String(l) !== String(from) && String(r) !== String(from);
            }),
          };
        if (isPersonPage(key)) {
          const m = /^\/api\/people\/(\d+)\?(.*)$/.exec(key)!;
          if (num(m[1]) !== into) return b;
          const other = pages.get(`/api/people/${from}?${m[2]}`);
          if (!other) return b;
          const perDay = new Map<string, Record<string, Json>>();
          for (const d of [...list(b.perDay), ...list(other.perDay)].map(obj)) {
            const k = `${d.day}|${d.instance}`;
            perDay.set(k, { ...d, plays: sum(perDay.get(k)?.plays, d.plays) });
          }
          return {
            ...b,
            accounts: [...list(b.accounts), ...list(other.accounts)],
            plays: sum(b.plays, other.plays),
            playedMs: sum(b.playedMs, other.playedMs),
            perDay: [...perDay.values()].sort((x, y) => String(x.day).localeCompare(String(y.day))),
            devices: [...list(b.devices), ...list(other.devices)],
            recent: [...list(b.recent), ...list(other.recent)]
              .sort((x, y) => String(obj(y).startedAt).localeCompare(String(obj(x).startedAt)))
              .slice(0, 10),
          };
        }
        const all = list(b.people).map(obj);
        const a = all.find((p) => num(p.id) === into);
        const z = all.find((p) => num(p.id) === from);
        if (!a || !z) return b;
        const perServer: Record<string, Json> = { ...obj(a.perServer) };
        for (const [srv, v] of Object.entries(obj(z.perServer))) {
          const cur = obj(perServer[srv]);
          perServer[srv] = {
            plays: sum(cur.plays, obj(v).plays),
            playedMs: sum(cur.playedMs, obj(v).playedMs),
          };
        }
        const merged = {
          ...a,
          accounts: [...list(a.accounts), ...list(z.accounts)],
          plays: sum(a.plays, z.plays),
          playedMs: sum(a.playedMs, z.playedMs),
          lastPlayAt: [a.lastPlayAt, z.lastPlayAt].filter(Boolean).sort().at(-1) ?? null,
          perServer,
        };
        return {
          ...b,
          people: all
            .filter((p) => num(p.id) !== from)
            .map((p) => (num(p.id) === into ? merged : p))
            .sort((x, y) => num(y.playedMs) - num(x.playedMs)),
        };
      });
    });
  }

  if (method === 'DELETE') {
    // Forgetting is for good: the person leaves every answer, and there is nothing to undo.
    const id = Number(/^\/api\/people\/(\d+)$/.exec(path)?.[1]);
    if (!id) return { status: 404, body: { error: 'notFound' } };
    standingStore().delete(id);
    edit((key, b) => {
      if (key === '/api/people/suggestions')
        return {
          suggestions: list(b.suggestions).filter(
            (x) => String(obj(obj(x).left).id) !== String(id) && String(obj(obj(x).right).id) !== String(id),
          ),
        };
      if (isPersonPage(key)) return b;
      return { ...b, people: list(b.people).filter((p) => num(obj(p).id) !== id) };
    });
    for (const k of peopleKeys().filter(isPersonPage))
      if (k.startsWith(`/api/people/${id}?`)) answers.delete(k);
    return ok();
  }

  if (path === '/api/people/apart') {
    const pairs = JSON.stringify(input.pairs);
    const hit = list(obj(body('/api/people/suggestions')).suggestions)
      .map(obj)
      .find((x) => JSON.stringify(x.pairs) === pairs);
    const given = [String(obj(hit?.left).name ?? ''), String(obj(hit?.right).name ?? '')];
    const side = (subject: Json | undefined) => {
      const first = obj(list(obj(subject).accounts)[0]);
      return {
        name: String(obj(subject).name ?? ''),
        account: String(first.label ?? first.account ?? ''),
        server: (first.instanceName as string | null | undefined) ?? null,
      };
    };
    return record('apart', given, () => {
      edit((key, b) =>
        key === '/api/people/suggestions'
          ? { suggestions: list(b.suggestions).filter((x) => JSON.stringify(obj(x).pairs) !== pairs) }
          : b,
      );
      const pair = list(input.pairs)[0];
      if (!hit || !pair) return;
      const entry = { pair, left: side(hit.left), right: side(hit.right) };
      const key = JSON.stringify([pair]);
      answers.set(MARKS, ok({ marks: [...list(obj(body(MARKS)).marks), entry] }));
      hiddenSuggestions.set(key, hit);
      markOf.set(nextId, key);
    });
  }

  const rename = /^\/api\/people\/(\d+)\/name$/.exec(path);
  if (rename) {
    const id = Number(rename[1]);
    const name = String(input.name ?? '');
    const people = list(obj(body('/api/people?days=30')).people).map(obj);
    const was = String(people.find((p) => num(p.id) === id)?.name ?? '');
    if (!name || name === was) return ok({ change: null });
    return record('rename', [was, name], () =>
      edit((key, b) => {
        if (key === '/api/people/suggestions') {
          const fix = (side: Json | undefined): Json =>
            num(obj(side).id) === id && obj(side).kind === 'viewer' ? { ...obj(side), name } : (side ?? null);
          return {
            suggestions: list(b.suggestions).map((x) => ({
              ...obj(x),
              left: fix(obj(x).left),
              right: fix(obj(x).right),
            })),
          };
        }
        if (isPersonPage(key))
          return num(obj(b.person).id) === id ? { ...b, person: { ...obj(b.person), name } } : b;
        return { ...b, people: list(b.people).map((p) => (num(obj(p).id) === id ? { ...obj(p), name } : p)) };
      }),
    );
  }

  if (path === '/api/people/link-seerr') {
    const viewer = num(input.viewer);
    const found = list(obj(body('/api/people/suggestions')).suggestions)
      .flatMap((x) => [obj(obj(x).left), obj(obj(x).right)])
      .find(
        (subject) =>
          subject.kind === 'seerr' &&
          String(obj(list(subject.accounts)[0]).account) === String(input.externalId),
      );
    if (!found) return { status: 404, body: { error: 'notFound' } };
    const seerr = obj(list(found.accounts)[0]);
    const { key: _key, ...rest } = seerr;
    const account = { ...rest, id: -nextId, lastPlayAt: null };
    const owner = list(obj(body('/api/people?days=30')).people)
      .map(obj)
      .find((p) => num(p.id) === viewer);
    return record('linkSeerr', [String(owner?.name ?? ''), String(found.name)], () =>
      edit((key, b) => {
        if (key === '/api/people/suggestions')
          return {
            suggestions: list(b.suggestions).filter(
              (x) => obj(obj(x).left).id !== found.id && obj(obj(x).right).id !== found.id,
            ),
          };
        const add = (p: Json) => ({ ...obj(p), accounts: [...list(obj(p).accounts), account] });
        if (isPersonPage(key)) return num(obj(b.person).id) === viewer ? add(b) : b;
        return { ...b, people: list(b.people).map((p) => (num(obj(p).id) === viewer ? add(p) : p)) };
      }),
    );
  }

  return { status: 409, body: { error: 'demo' } };
}

// ----------------------------------------------------------------- signals

const SIGNALS_ALL = '/api/signals?limit=200&view=all';
const SIGNAL_RULES = '/api/signals/rules';
type Item = Record<string, Json>;
let signalItems: Item[] | null = null;
/** Every recorded signal, kept in memory so a decision shows in every view at once. */
const signalStore = (): Item[] => (signalItems ??= list(obj(body(SIGNALS_ALL)).signals).map(obj));
let exceptionItems: Item[] | null = null;
/** What was taught, kept in memory: a teaching shows in the person's list at once, and Remove takes it out. */
const exceptionStore = (): Item[] =>
  (exceptionItems ??= list(obj(body('/api/signals/exceptions')).exceptions).map(obj));
let nextException = 9000;

/** The parts of a place key (`at:CC|Region|Town`) the page words. */
function placeParts(key: string): Json {
  const [country, region, city] = key.slice(3).split('|').map(decodeURIComponent);
  return { country: country ?? '', region: region || null, city: city || null };
}

/** The list line for something taught from a signal, as the server would write it. */
function taughtFrom(s: Item, t: Item, at: string): Item {
  const plays = list(obj(s.evidence).plays).map(obj);
  const label =
    t.kind === 'network'
      ? (plays.find((p) => p.asn === t.value)?.network ?? null)
      : t.kind === 'device'
        ? (plays.find((p) => p.deviceId === t.value)?.device ?? null)
        : null;
  return {
    id: nextException++,
    person: s.person ?? null,
    kind: t.kind ?? null,
    value: t.kind === 'away' ? String(s.firstAt) : String(t.value),
    rule: t.kind === 'limit' ? (t.rule ?? null) : null,
    until: t.kind === 'away' ? `${String(t.until)}T23:59:59.999Z` : null,
    expires: null,
    ended: false,
    label,
    place: t.kind === 'place' ? placeParts(String(t.value)) : null,
    signal: s.id ?? null,
    actor: 'Demo',
    at,
  };
}
const isOpen = (s: Item) => (s.status === 'new' || s.status === 'acknowledged') && s.resolvedAt === null;

/** The answer of `GET /api/signals`, from the signals as they stand: a view, one person, one kind. */
function signalsList(url: URL): Answer {
  const base = obj(body(SIGNALS_ALL));
  const rules = list(obj(body(SIGNAL_RULES)).rules).map(obj);
  const on = new Set(rules.filter((r) => r.enabled === true).map((r) => String(r.id)));
  const view = url.searchParams.get('view') ?? 'open';
  const person = Number(url.searchParams.get('person')) || null;
  const kind = url.searchParams.get('rule');
  const rank = (s: Item) => ({ high: 3, medium: 2, low: 1 })[String(s.confidence)] ?? 0;
  const all = signalStore().filter((s) => on.has(String(s.rule)));
  const shown = all
    .filter(
      (s) =>
        (view === 'all' || (view === 'open' ? isOpen(s) : s.status === view)) &&
        (!person || obj(s.person).id === person) &&
        (!kind || s.rule === kind),
    )
    .sort(
      (a, b) =>
        rank(b) - rank(a) || String(b.lastAt).localeCompare(String(a.lastAt)) || Number(b.id) - Number(a.id),
    );
  const people = new Map<number, { id: number; name: string; rules: Record<string, number> }>();
  for (const s of all.filter(isOpen)) {
    const p = obj(s.person);
    const row = people.get(Number(p.id)) ?? { id: Number(p.id), name: String(p.name), rules: {} };
    row.rules[String(s.rule)] = (row.rules[String(s.rule)] ?? 0) + 1;
    people.set(row.id, row);
  }
  const total = (p: { rules: Record<string, number> }) => Object.values(p.rules).reduce((n, v) => n + v, 0);
  return ok({
    ...base,
    signals: shown.slice(0, 100),
    more: shown.length > 100,
    counts: {
      open: all.filter(isOpen).length,
      expected: all.filter((s) => s.status === 'expected').length,
      confirmed: all.filter((s) => s.status === 'confirmed').length,
    },
    // What was decided by hand (not covered by another decision), and how much of it was "expected".
    decided: {
      total: all.filter((s) => s.status !== 'new' && s.via === null).length,
      expected: all.filter((s) => s.status === 'expected' && s.via === null).length,
    },
    people: [...people.values()].sort((a, b) => total(b) - total(a) || a.name.localeCompare(b.name)),
    rules: rules.map((r) => ({ id: r.id ?? null, enabled: r.enabled ?? false, missing: r.missing ?? [] })),
  });
}

/**
 * What a teaching would cover, as far as the demo can tell without the rules: another open signal of the
 * same person that shows a place, network, country or device that was taught, or (holiday mode) a location
 * signal that ended before the holiday does.
 */
function signalsCovered(s: Item, teach: Item[]): Item[] {
  const person = obj(s.person).id;
  const location = ['impossibleTravel', 'concurrentPlaces', 'geography'];
  return signalStore().filter((o) => {
    if (o === s || obj(o.person).id !== person || o.status !== 'new' || o.resolvedAt !== null) return false;
    const plays = list(obj(o.evidence).plays).map(obj);
    return teach.some((t) =>
      t.kind === 'away'
        ? location.includes(String(o.rule)) && String(o.lastAt).slice(0, 10) <= String(t.until)
        : t.kind === 'place'
          ? plays.some((p) => p.place === t.value)
          : t.kind === 'network'
            ? plays.some((p) => p.asn === t.value)
            : t.kind === 'country'
              ? plays.some((p) => p.country === t.value)
              : t.kind === 'device'
                ? plays.some((p) => p.deviceId === t.value)
                : false,
    );
  });
}

function signalsMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const decide = /^\/api\/signals\/(\d+)\/status$/.exec(path);
  if (decide) {
    const s = signalStore().find((x) => Number(x.id) === Number(decide[1]));
    if (!s) return notFound();
    const status = String(input.status);
    const teach = list(input.teach).map(obj);
    const covered = status === 'expected' ? signalsCovered(s, teach) : [];
    if (input.dryRun === true) return ok({ signal: s, covered: covered.map((c) => c.id as Json) });
    const at = new Date().toISOString();
    const from = String(s.status);
    const reopened: Item[] = [];
    // Taking an "expected" back also takes back what it taught and reopens what it covered.
    if (s.status === 'expected' && status !== 'expected') {
      exceptionItems = exceptionStore().filter((e) => e.signal !== s.id);
      for (const o of signalStore())
        if (o.via === s.id) {
          Object.assign(o, { status: 'new', statusAt: null, statusBy: null, note: null, via: null });
          reopened.push(o);
        }
    }
    for (const t of teach) exceptionStore().push(taughtFrom(s, t, at));
    Object.assign(s, {
      status,
      statusAt: status === 'new' ? null : at,
      statusBy: status === 'new' ? null : 'Demo Admin',
      note: status === 'new' || typeof input.note !== 'string' || input.note === '' ? null : input.note,
      via: null,
    });
    // The log writes what happened, with the decider and the reason.
    logDecision(s, from, status, s.note ?? null, teach, covered);
    for (const o of reopened)
      logAdd({
        kind: 'status',
        person: o.person ?? null,
        signal: o.id ?? null,
        rule: o.rule ?? null,
        from: 'expected',
        to: 'new',
        via: s.id ?? null,
        brief: briefOfSignal(o),
      });
    for (const o of covered)
      Object.assign(o, { status: 'expected', statusAt: at, statusBy: 'Demo Admin', via: s.id });
    // A confirmation moves the person's standing; any other decision takes that movement back.
    standingOnSignal(s);
    return ok({ signal: s, covered: covered.map((c) => c.id as Json) });
  }
  const gone = /^\/api\/signals\/exceptions\/(\d+)$/.exec(path);
  if (method === 'DELETE' && gone) {
    const before = exceptionStore().length;
    exceptionItems = exceptionStore().filter((e) => Number(e.id) !== Number(gone[1]));
    return exceptionStore().length < before ? ok({ ok: true }) : notFound();
  }
  if (method === 'POST' && path === '/api/signals/exceptions') {
    const person = signalStore()
      .map((s) => obj(s.person))
      .find((p) => p.id === input.person);
    const people = obj(body('/api/people?days=365'));
    const found =
      person ??
      list(people.people)
        .map(obj)
        .find((p) => p.id === input.person) ??
      null;
    if (!found || typeof input.until !== 'string') return { status: 400, body: { error: 'invalidInput' } };
    const at = new Date().toISOString();
    const exception: Item = {
      id: nextException++,
      person: { id: found.id ?? null, name: found.name ?? null },
      kind: 'away',
      value: typeof input.from === 'string' ? `${input.from}T00:00:00.000Z` : at,
      rule: null,
      until: `${input.until}T23:59:59.999Z`,
      expires: null,
      ended: false,
      label: null,
      place: null,
      signal: null,
      actor: 'Demo',
      at,
    };
    exceptionStore().push(exception);
    return ok({ exception });
  }
  const rule = /^\/api\/signals\/rules\/([A-Za-z]+)$/.exec(path);
  if (method === 'PUT' && rule) {
    const view = obj(body(SIGNAL_RULES));
    let saved: Json = null;
    const rules = list(view.rules).map((r) => {
      if (obj(r).id !== rule[1]) return r;
      const settings = obj(input.settings as Json);
      saved = { ...obj(r), enabled: settings.enabled === true, settings };
      return saved;
    });
    if (!saved) return notFound();
    answers.set(SIGNAL_RULES, ok({ ...view, rules }));
    return ok(saved);
  }
  if (method === 'PUT' && path === '/api/signals/general') {
    const view = obj(body(SIGNAL_RULES));
    const general = {
      warmupDays: Math.min(90, Math.max(0, Number(input.warmupDays) || 0)),
      keepDays: Math.min(1095, Math.max(30, Number(input.keepDays) || 30)),
    };
    answers.set(SIGNAL_RULES, ok({ ...view, general }));
    return ok({ general });
  }
  if (path === '/api/signals/run') {
    const run = obj(obj(body(SIGNALS_ALL)).run);
    return ok({ state: { ...run, lastRunAt: new Date().toISOString(), partial: false, raised: 0 } });
  }
  // The test of a detection is a recording at the settings it had; changing them does not change it.
  return { status: 409, body: { error: 'demo' } };
}

// ---------------------------------------------------------------- standing
const numOf = (v: Json | undefined) => Number(v);

/**
 * The recording holds each person's history (`/api/standing/<id>`). Everything derived from it (the list,
 * the number, when it is clean again) is worked out here with the same functions the server uses, so a
 * decision or an adjustment in the demo moves standing the way it does on a real install. One thing is
 * not taken from the recording: when a line ends. The recording was made before today, and a date far
 * in the future is not moved with the rest, so it is worked out again from the incident and the terms.
 */
const STANDING_SETTINGS = '/api/standing/settings';
let standingLines: Map<number, Item[]> | null = null;
const standingNames = new Map<number, string>();
let standingNext = 1_000_000;

const standingEnd = (l: Item): string =>
  new Date(Date.parse(String(l.occurredAt)) + (numOf(l.holdDays) + numOf(l.fadeDays)) * DAY).toISOString();

function standingStore(): Map<number, Item[]> {
  if (standingLines) return standingLines;
  standingLines = new Map();
  for (const [key, answer] of answers) {
    const m = /^\/api\/standing\/(\d+)$/.exec(key);
    if (!m) continue;
    const b = obj(answer.body);
    standingNames.set(Number(m[1]), String(obj(b.person).name ?? ''));
    standingLines.set(
      Number(m[1]),
      list(b.lines)
        .map(obj)
        .map((l) => ({ ...l, endsAt: standingEnd(l) })),
    );
  }
  return standingLines;
}

const standingSettings = () => normalizeStanding(obj(body(STANDING_SETTINGS)).settings);

const coreLine = (l: Item): StandingLine => ({
  id: numOf(l.id),
  origin: numOf(obj(l.origin).id),
  points: numOf(l.points),
  at: Date.parse(String(l.at)),
  occurredAt: Date.parse(String(l.occurredAt)),
  holdDays: numOf(l.holdDays),
  fadeDays: numOf(l.fadeDays),
  withdrawnAt: l.withdrawn ? Date.parse(String(obj(l.withdrawn).at)) : null,
});

const standingSummary = (lines: Item[]) => summarizeStanding(lines.map(coreLine), Date.now());

function standingGet(path: string, url: URL): Answer {
  const store = standingStore();
  if (path === '/api/standing') {
    const people = [...store]
      .map(([id, lines]) => ({ id, s: standingSummary(lines.filter((l) => !l.withdrawn)) }))
      .filter((p) => p.s.standing < 100)
      .map(({ id, s }) => ({
        id,
        standing: s.standing,
        band: s.band,
        counting: s.counting,
        cleanOn: s.cleanOn === null ? null : new Date(s.cleanOn).toISOString(),
        groups: s.groups.length,
      }))
      .sort((a, b) => a.standing - b.standing || a.id - b.id);
    return ok({ people, settings: standingSettings() } as unknown as Json);
  }
  if (path === STANDING_SETTINGS) return ok({ settings: standingSettings() } as unknown as Json);
  if (path === '/api/standing/preview') {
    const sig = signalStore().find((s) => numOf(s.id) === Number(url.searchParams.get('signal')));
    if (!sig) return notFound();
    const person = numOf(obj(sig.person).id);
    const settings = standingSettings();
    const mine = store.get(person) ?? [];
    const active = mine.filter((l) => !l.withdrawn).map(coreLine);
    const p = previewConfirm(
      active,
      settings,
      String(sig.rule) as RuleId,
      person,
      Date.parse(String(sig.lastAt)),
      Date.now(),
    );
    return ok({
      rule: sig.rule,
      person: sig.person,
      weight: settings.weights[String(sig.rule) as RuleId],
      holdDays: settings.holdDays,
      fadeDays: settings.fadeDays,
      from: p.from,
      to: p.to,
      endsAt: new Date(p.endsAt).toISOString(),
      counted: mine.find((l) => l.signal === sig.id && !l.withdrawn) ?? null,
    } as unknown as Json);
  }
  const one = /^\/api\/standing\/(\d+)$/.exec(path);
  const lines = one ? store.get(Number(one[1])) : undefined;
  if (!one || !lines) return notFound();
  const id = Number(one[1]);
  const s = standingSummary(lines.filter((l) => !l.withdrawn));
  return ok({
    ...obj(body(path)),
    person: { id, name: standingNames.get(id) ?? '' },
    settings: standingSettings(),
    standing: { standing: s.standing, band: s.band, counting: s.counting, cleanOn: null, groups: [] },
    lines: [...lines].sort((a, b) => String(b.at).localeCompare(String(a.at)) || numOf(b.id) - numOf(a.id)),
    more: false,
    now: new Date().toISOString(),
  } as unknown as Json);
}

function standingAdd(person: number, name: string, line: Item): Item {
  const store = standingStore();
  const settings = standingSettings();
  const now = new Date().toISOString();
  const made: Item = {
    id: standingNext++,
    kind: 'manual',
    rule: null,
    signal: null,
    holdDays: settings.holdDays,
    fadeDays: settings.fadeDays,
    occurredAt: now,
    at: now,
    actor: 'Demo',
    note: null,
    origin: { id: person, name },
    withdrawn: null,
    ...line,
  };
  made.endsAt = standingEnd(made);
  standingNames.set(person, name);
  store.set(person, [...(store.get(person) ?? []), made]);
  return made;
}

/** A decision about a signal: confirming adds its line, anything else takes the line back. */
function standingOnSignal(s: Item): void {
  const person = numOf(obj(s.person).id);
  const mine = standingStore().get(person) ?? [];
  const live = mine.find((l) => l.signal === s.id && !l.withdrawn);
  if (s.status === 'confirmed') {
    if (live) return;
    const weight = standingSettings().weights[String(s.rule) as RuleId] ?? 0;
    standingAdd(person, String(obj(s.person).name), {
      kind: 'signal',
      rule: s.rule ?? null,
      signal: s.id ?? null,
      points: -weight,
      occurredAt: String(s.lastAt),
    });
  } else if (live) {
    live.withdrawn = { at: new Date().toISOString(), by: 'Demo', why: String(s.status), note: null };
  }
}

function standingMerge(into: number, from: number): void {
  const store = standingStore();
  const moved = store.get(from);
  if (!moved) return;
  store.set(into, [...(store.get(into) ?? []), ...moved]);
  store.delete(from);
}

function standingMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const store = standingStore();
  if (method === 'PUT' && path === STANDING_SETTINGS) {
    // Like the server: what the body leaves out stays as it was.
    const cur = standingSettings();
    const settings = normalizeStanding({
      ...cur,
      ...input,
      weights: { ...cur.weights, ...obj(input.weights) },
    });
    answers.set(STANDING_SETTINGS, ok({ settings } as unknown as Json));
    return ok({ settings } as unknown as Json);
  }
  const adjust = /^\/api\/standing\/(\d+)\/adjust$/.exec(path);
  if (adjust) {
    const id = Number(adjust[1]);
    const points = numOf(input.points);
    const note = typeof input.note === 'string' ? input.note.replace(/\s+/g, ' ').trim() : '';
    if (
      !store.has(id) ||
      !Number.isInteger(points) ||
      points === 0 ||
      Math.abs(points) > 50 ||
      note.length < 3
    )
      return { status: 400, body: { error: 'invalidInput' } };
    const made = standingAdd(id, standingNames.get(id) ?? '', { points, note });
    return ok({ line: made } as unknown as Json);
  }
  const take = /^\/api\/standing\/lines\/(\d+)\/withdraw$/.exec(path);
  if (take) {
    for (const lines of store.values()) {
      const l = lines.find((x) => numOf(x.id) === Number(take[1]));
      if (!l) continue;
      if (l.kind !== 'manual') return { status: 409, body: { error: 'viaSignal' } };
      if (l.withdrawn) return { status: 409, body: { error: 'alreadyWithdrawn' } };
      const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
      l.withdrawn = { at: new Date().toISOString(), by: 'Demo', why: 'manual', note };
      return ok({ ok: true });
    }
    return notFound();
  }
  return { status: 409, body: { error: 'demo' } };
}

// -------------------------------------------------------------- violations

const LOG_ALL = '/api/violations?limit=100';
const LOG_SETTINGS = '/api/violations/settings';
let logItems: Item[] | null = null;
const frozenCopies = new Map<number, Json>();
/** Every recorded log entry, kept in memory so a decision made in the demo shows up in the list at once. */
const logStore = (): Item[] => (logItems ??= list(obj(body(LOG_ALL)).events).map(obj));
const byNewest = (a: Item, b: Item) =>
  String(b.at).localeCompare(String(a.at)) || Number(b.id) - Number(a.id);
const nextLogId = () => logStore().reduce((n, e) => Math.max(n, Number(e.id)), 0) + 1;

/** The signal as the log keeps it of a detection: numbers and the two ends, no titles, no addresses. */
function briefOfSignal(s: Item): Json {
  const ev = obj(s.evidence);
  return briefOf({
    confidence: (s.confidence ?? 'low') as 'low',
    count: Number(s.count ?? 1),
    firstAt: String(s.firstAt ?? ''),
    lastAt: String(s.lastAt ?? ''),
    evidence: { plays: list(ev.plays), facts: obj(ev.facts), caveats: list(ev.caveats) } as never,
  }) as unknown as Json;
}

function logAdd(e: Item): Item {
  const row: Item = {
    id: nextLogId(),
    at: new Date().toISOString(),
    kind: 'status',
    person: null,
    signal: null,
    now: null,
    rule: null,
    from: null,
    to: null,
    via: null,
    by: 'Demo Admin',
    note: null,
    brief: null,
    detail: null,
    frozen: false,
    ...e,
  };
  logStore().push(row);
  return row;
}

/** What the log writes when a signal is decided: the decision, and the ones it covered. */
function logDecision(s: Item, from: string, to: string, note: Json, teach: Item[], covered: Item[]) {
  const row = logAdd({
    kind: 'status',
    person: s.person ?? null,
    signal: s.id ?? null,
    rule: s.rule ?? null,
    from,
    to,
    note,
    brief: briefOfSignal(s),
    detail: {
      taught: teach.map((t) => ({ kind: t.kind ?? null, value: t.value ?? null })),
      covered: covered.map((c) => c.id as Json),
    },
    frozen: to === 'confirmed',
  });
  if (to === 'confirmed')
    frozenCopies.set(Number(row.id), {
      rule: s.rule ?? null,
      key: s.key ?? '',
      person: obj(s.person).name ?? '',
      firstAt: s.firstAt ?? null,
      lastAt: s.lastAt ?? null,
      count: s.count ?? 1,
      confidence: s.confidence ?? 'low',
      evidence: s.evidence ?? { plays: [], facts: {}, caveats: [] },
    });
  for (const c of covered)
    logAdd({
      kind: 'status',
      person: c.person ?? null,
      signal: c.id ?? null,
      rule: c.rule ?? null,
      from: 'new',
      to: 'expected',
      via: s.id ?? null,
      brief: briefOfSignal(c),
    });
}

/** The entries as they read now: what became of their signal is the signal's own state. */
function logView(e: Item): Item {
  const s = e.signal ? signalStore().find((x) => x.id === e.signal) : undefined;
  return s
    ? {
        ...e,
        now: { status: s.status ?? 'new', resolved: s.resolvedAt !== null && s.resolvedAt !== undefined },
      }
    : e;
}

function logFilter(p: URLSearchParams): Item[] {
  const g = GROUP_KINDS[(p.get('group') ?? 'all') as Group] ?? GROUP_KINDS.all;
  const person = Number(p.get('person')) || null;
  const rule = p.get('rule');
  const q = (p.get('q') ?? '').trim().toLowerCase();
  const from = p.get('from');
  const to = p.get('to');
  return logStore()
    .filter(
      (e) =>
        (!g.kinds || g.kinds.includes(e.kind as 'status')) &&
        (!g.to || e.to === g.to) &&
        (!person || obj(e.person).id === person) &&
        (!rule || e.rule === rule) &&
        (!from || String(e.at) >= from) &&
        (!to || String(e.at) < to) &&
        (!q ||
          [obj(e.person).name, e.by, e.note].some(
            (x) => typeof x === 'string' && x.toLowerCase().includes(q),
          )),
    )
    .sort(byNewest);
}

function logList(url: URL): Answer {
  const p = url.searchParams;
  const limit = Math.min(100, Math.max(1, Number(p.get('limit')) || 50));
  const rows = logFilter(p);
  const before = Number(p.get('before')) || 0;
  const start = before ? rows.findIndex((e) => Number(e.id) === before) + 1 : 0;
  const page = rows.slice(start, start + limit);
  const more = start + limit < rows.length;
  const oldest = logStore().reduce<string | null>(
    (o, e) => (o === null || String(e.at) < o ? String(e.at) : o),
    null,
  );
  return ok({
    events: page.map(logView),
    more,
    next: more ? ((page.at(-1)?.id as Json) ?? null) : null,
    oldest,
    total: before ? null : Math.min(rows.length, 20_001),
  });
}

function logCase(id: number): Answer {
  const e = logStore().find((x) => Number(x.id) === id);
  if (!e) return notFound();
  const history = (e.signal ? logStore().filter((x) => x.signal === e.signal) : [e])
    .sort((a, b) => String(a.at).localeCompare(String(b.at)) || Number(a.id) - Number(b.id))
    .map(logView);
  const live = e.signal ? signalStore().find((x) => x.id === e.signal) : undefined;
  // Evidence: the copy kept at the latest confirmation (recorded, or made in this visit), else the signal's own.
  let evidence: Json = null;
  for (const h of [...history].reverse()) {
    const kept = frozenCopies.get(Number(h.id));
    const recorded = obj(body(`/api/violations/${h.id}`)).evidence;
    const frozen: Json | undefined = kept ? { source: 'frozen', at: h.at ?? null, snapshot: kept } : recorded;
    if (frozen && obj(frozen).source === 'frozen') {
      evidence = frozen;
      break;
    }
  }
  if (!evidence && live)
    evidence = {
      source: 'live',
      at: live.lastAt ?? null,
      snapshot: {
        rule: live.rule ?? null,
        key: live.key ?? '',
        person: obj(live.person).name ?? '',
        firstAt: live.firstAt ?? null,
        lastAt: live.lastAt ?? null,
        count: live.count ?? 1,
        confidence: live.confidence ?? 'low',
        evidence: live.evidence ?? { plays: [], facts: {}, caveats: [] },
      },
    };
  return ok({ event: logView(e), history, evidence, open: live !== undefined });
}

function logTimeline(url: URL): Answer {
  const exact = answers.get(normalize(`${url.pathname}${url.search}`));
  if (exact) return exact;
  const range = [30, 365].includes(Number(url.searchParams.get('range')))
    ? url.searchParams.get('range')
    : '90';
  return answers.get(`/api/violations/timeline?range=${range}`) ?? notFound();
}

function logMutation(method: string, path: string, input: Record<string, Json>): Answer {
  if (method === 'PUT' && path === LOG_SETTINGS) {
    const settings = {
      keepDays: Math.min(3650, Math.max(90, Number(input.keepDays) || 90)),
      confirmedDays: Math.min(7300, Math.max(0, Number(input.confirmedDays) || 0)),
    };
    answers.set(LOG_SETTINGS, ok({ settings }));
    logAdd({ kind: 'settings', detail: { log: true } });
    return ok({ settings });
  }
  if (path === '/api/violations/notes') {
    const s = signalStore().find((x) => Number(x.id) === Number(input.signal));
    const text = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
    if (!s || !text) return { status: 400, body: { error: 'invalid' } };
    logAdd({
      kind: 'note',
      person: s.person ?? null,
      signal: s.id ?? null,
      rule: s.rule ?? null,
      note: text,
    });
    return ok({ ok: true });
  }
  return { status: 409, body: { error: 'demo' } };
}

// ------------------------------------------------------------- automations

const AUTOMATIONS = '/api/automations';
let automations: Item | null = null;
/** The recorded overview, kept in memory so a rule made or turned on shows everywhere at once. */
const automationStore = (): Item => (automations ??= structuredClone(obj(body(AUTOMATIONS))));
const automationRules = (): Item[] => list(automationStore().rules) as Item[];

function automationRuns(url: URL): Answer {
  const before = Number(url.searchParams.get('before')) || Infinity;
  const rule = Number(url.searchParams.get('rule')) || null;
  const limit = Math.min(100, Number(url.searchParams.get('limit')) || 25);
  const runs = list(automationStore().runs)
    .map(obj)
    .filter((r) => Number(r.id) < before && (!rule || r.ruleId === rule))
    .slice(0, limit);
  return ok({ runs });
}

const reaches = (definition: Item): boolean =>
  list(definition.actions).some((a) => ['message', 'end'].includes(String(obj(a).kind)));

/** What a rule says, as one string: a test of this and a rule that says this are the same. */
const said = (r: Item) => JSON.stringify([r.definition, r.limits]);

function automationsMutation(method: string, path: string, input: Record<string, Json>): Answer {
  const store = automationStore();
  if (method === 'PUT' && path === '/api/automations/settings') {
    // A partial body keeps what it does not name, as the server does.
    const was = obj(store.settings);
    const num = (k: string, fallback: number) => Number(input[k] ?? was[k]) || fallback;
    const settings = {
      enabled: (input.enabled ?? was.enabled) !== false,
      perHour: Math.min(500, Math.max(1, num('perHour', 30))),
      endsPerHour: Math.min(60, Math.max(1, num('endsPerHour', 3))),
      keepDays: Math.min(365, Math.max(7, num('keepDays', 90))),
    };
    store.settings = settings;
    return ok({ settings });
  }
  if (method === 'POST' && path === '/api/automations/preview') {
    const definition = obj(input.definition);
    const recorded = recordedMutations[`POST /api/automations/preview#${String(definition.trigger)}`];
    if (!recorded) return { status: 409, body: { error: 'demo' } };
    const answer = obj(shiftTimes(recorded.body, shift, capturedAt));
    // A test of the rule as it is saved, over a month, is what turning it on asks for; it names the version it tried.
    const saved = automationRules().find((r) => r.id === input.ruleId);
    if (saved) answer.hash = String(saved.hash);
    if (saved && said(saved) === said({ definition, limits: obj(input.limits) }) && Number(input.days) >= 30)
      saved.tested = true;
    return ok(answer);
  }
  if (method === 'POST' && path === '/api/automations') {
    const rules = automationRules();
    if (rules.length >= Number(store.maxRules)) return { status: 409, body: { error: 'tooManyRules' } };
    const definition = obj(input.definition);
    const made: Item = {
      id: rules.reduce((n, r) => Math.max(n, Number(r.id)), 0) + 1,
      name: String(input.name ?? '').trim(),
      mode: 'watch',
      definition,
      limits: obj(input.limits),
      hash: `demo-${rules.length + 1}-0`,
      tested: false,
      reaches: reaches(definition),
      actedBy: null,
      actedAt: null,
      lastAt: null,
      perDay: list(store.days).map(() => [0, 0, 0]),
    };
    if (!made.name) return { status: 400, body: { error: 'invalidRule' } };
    rules.push(made);
    return ok(made, 201);
  }
  const one = /^\/api\/automations\/(\d+)(\/mode)?$/.exec(path);
  const rule = one ? automationRules().find((r) => Number(r.id) === Number(one[1])) : undefined;
  if (!one || !rule) return notFound();
  if (method === 'DELETE') {
    store.rules = automationRules().filter((r) => r !== rule);
    store.runs = list(store.runs).filter((r) => obj(r).ruleId !== rule.id);
    return ok();
  }
  if (method === 'PUT') {
    const before = said(rule);
    const definition = obj(input.definition);
    Object.assign(rule, {
      name: String(input.name ?? rule.name),
      definition,
      limits: obj(input.limits),
      reaches: reaches(definition),
    });
    // What it says changed, so what was tried no longer holds: a rule that can reach a player watches again.
    if (said(rule) !== before) {
      rule.tested = false;
      rule.hash = `demo-${String(rule.id)}-${Date.now()}`;
      if (rule.reaches === true && rule.mode === 'act') rule.mode = 'watch';
    }
    return ok(rule);
  }
  const mode = String(input.mode);
  if (mode === 'act' && rule.reaches === true) {
    if (input.hash !== rule.hash) return { status: 409, body: { error: 'ruleChanged' } };
    if (rule.tested !== true) return { status: 409, body: { error: 'testFirst' } };
    if (input.confirm !== true) return { status: 400, body: { error: 'confirm' } };
  }
  Object.assign(rule, {
    mode,
    actedBy: mode === 'act' ? 'Demo' : rule.actedBy,
    actedAt: mode === 'act' ? new Date().toISOString() : rule.actedAt,
  });
  return ok(rule);
}

/** The file of an export: what the list shows, as the columns the real one starts with. */
function logExport(input: Record<string, Json>): Response {
  const p = new URLSearchParams();
  for (const k of ['person', 'rule', 'group', 'q', 'from', 'to'])
    if (input[k] !== undefined && input[k] !== null && input[k] !== '') p.set(k, String(input[k]));
  const rows = logFilter(p);
  const format = input.format === 'json' ? 'json' : 'csv';
  logAdd({ kind: 'export', detail: { format, rows: rows.length, truncated: false } });
  const word = (e: Item) => {
    const to = (e.to ?? null) as 'confirmed' | null;
    return {
      event: eventLabel(e.kind as 'status', to),
      detection: e.rule ? RULE_LABEL[e.rule as keyof typeof RULE_LABEL] : '',
      summary:
        e.rule && e.brief && e.kind !== 'export' && e.kind !== 'settings'
          ? summarize(e.rule as 'dormancy', e.brief as never)
          : '',
    };
  };
  const text =
    format === 'json'
      ? JSON.stringify({ events: rows.map((e) => ({ ...logView(e), ...word(e) })) }, null, 2)
      : [
          csvRow(['time', 'person', 'detection', 'event', 'summary', 'by', 'note', 'signal']),
          ...rows.map((e) =>
            csvRow([
              e.at,
              obj(e.person).name,
              word(e).detection,
              word(e).event,
              word(e).summary,
              e.by,
              e.note,
              e.signal,
            ] as never),
          ),
        ].join('');
  return new Response(text, {
    status: 200,
    headers: {
      'content-type': format === 'json' ? 'application/json' : 'text/csv',
      'content-disposition': `attachment; filename="wardarr-log.${format}"`,
      'x-wardarr-rows': String(rows.length),
      'x-wardarr-truncated': '0',
    },
  });
}

export function installDemo(): void {
  const posters: Record<string, string> = {};
  for (const [file, url] of Object.entries(posterFiles)) {
    posters[file.replace(/^.*\//, '').replace(/\.webp$/, '')] = url;
  }
  setDemoPosters(posters);
  setDemoAvatars(
    Object.fromEntries(
      Object.entries(avatarFiles).map(([path, url]) => [
        Number(/person-(\d+)\.svg$/.exec(path)?.[1] ?? 0),
        url,
      ]),
    ),
  );

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/'))
      return realFetch(input, init);
    const method = (init?.method ?? 'GET').toUpperCase();
    // A file, not JSON: the log's export.
    if (method === 'POST' && url.pathname === '/api/violations/export') {
      await new Promise((r) => setTimeout(r, 250));
      const sent = typeof init?.body === 'string' ? (JSON.parse(init.body) as Json) : null;
      return logExport(obj(sent));
    }
    const answer = method === 'GET' ? get(url.pathname, url) : await mutate(method, url.pathname, init);
    // A short pause, so loading states look like they do against a server.
    await new Promise((r) => setTimeout(r, method === 'GET' ? 120 : 250));
    if (answer.status === 204) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  window.EventSource = DemoEventSource as unknown as typeof EventSource;
  banner();
}
