#!/usr/bin/env node
// Captures the demo data: starts the built Wardarr server against the demo
// mocks (services.mjs), sets it up like a real install and records every
// API answer the web UI asks for. The result is
// apps/web/src/demo/fixtures.json, which the demo build serves in place of a
// server.
//
// Usage (after `pnpm build`): node scripts/demo/capture.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { indexerStatusChanges } from '../../apps/e2e/mocks/indexers.mjs';
import { ANNEX_PLAYED } from './catalog.mjs';
import { DEMO_DISKS } from './disks.mjs';
import { DEMO_KEY, FILMS, SERIES } from './titles.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const MOCK_PORT = Number(process.env.DEMO_MOCK_PORT ?? 19300);
const PORT = Number(process.env.DEMO_CAPTURE_PORT ?? 18585);
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(root, 'apps/web/src/demo/fixtures.json');

/** Hosts in the captured data are replaced with names a real install would use. */
const HOSTS = [
  [`${MOCK}/sonarr-4k`, 'http://sonarr-4k:8989'],
  [`${MOCK}/sonarr`, 'http://sonarr:8989'],
  [`${MOCK}/radarr-4k`, 'http://radarr-4k:7878'],
  [`${MOCK}/radarr`, 'http://radarr:7878'],
  [`${MOCK}/lidarr`, 'http://lidarr:8686'],
  [`${MOCK}/prowlarr`, 'http://prowlarr:9696'],
  [`${MOCK}/qbittorrent`, 'http://qbittorrent:8080'],
  [`${MOCK}/sabnzbd`, 'http://sabnzbd:8080'],
  [`${MOCK}/jellyfin-annex`, 'http://jellyfin-annex:8096'],
  [`${MOCK}/jellyfin`, 'http://jellyfin:8096'],
  [`${MOCK}/emby`, 'http://emby:8096'],
  [`${MOCK}/seerr`, 'http://seerr:5055'],
  [`${MOCK}/tdarr`, 'http://tdarr:8265'],
  [`${MOCK}/hook`, 'https://hooks.example.com'],
  [`${MOCK}/ntfy`, 'https://ntfy.example.com'],
  [MOCK, 'http://wardarr.example.com'],
];

const INSTANCES = [
  ['sonarr', 'Sonarr', 'sonarr', { apiKey: DEMO_KEY }],
  ['sonarr', 'Sonarr 4K', 'sonarr-4k', { apiKey: DEMO_KEY }],
  ['radarr', 'Radarr', 'radarr', { apiKey: DEMO_KEY }],
  ['radarr', 'Radarr 4K', 'radarr-4k', { apiKey: DEMO_KEY }],
  ['lidarr', 'Lidarr', 'lidarr', { apiKey: DEMO_KEY }],
  ['prowlarr', 'Prowlarr', 'prowlarr', { apiKey: DEMO_KEY }],
  ['qbittorrent', 'qBittorrent', 'qbittorrent', { username: 'demo', password: 'demo-password' }],
  ['sabnzbd', 'SABnzbd', 'sabnzbd', { apiKey: DEMO_KEY }],
  ['jellyfin', 'Jellyfin', 'jellyfin', { apiKey: DEMO_KEY }],
  ['jellyfin', 'Jellyfin Annex', 'jellyfin-annex', { apiKey: DEMO_KEY }],
  ['emby', 'Emby', 'emby', { apiKey: DEMO_KEY }],
  ['seerr', 'Seerr', 'seerr', { apiKey: DEMO_KEY }],
  ['tdarr', 'Tdarr', 'tdarr', {}],
];
const ADMIN = { username: 'demo', password: 'demo-password-1' };
const USERS = [
  { username: 'mira', password: 'demo-password-2', displayName: 'Mira', role: 'user', seerrId: 2 },
  { username: 'jonas', password: 'demo-password-3', displayName: 'Jonas', role: 'user', seerrId: 3 },
];

const children = [];
const stop = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('exit', stop);

function start(args, env = {}) {
  const child = spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  children.push(child);
  return child;
}

async function waitFor(url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${url} did not come up`);
}

let cookie = '';
let csrf = '';
/**
 * Three keys for the read API: one in use, one that reads people and expires in a month, one revoked.
 * The secrets are never recorded: only the list is, with ids made stable below.
 */
async function seedApiKeys() {
  const dashboard = await must('POST', '/api/api-keys', {
    name: 'Home dashboard',
    scopes: ['sessions:read', 'usage:read'],
    expiresInDays: null,
  });
  await must('POST', '/api/api-keys', {
    name: 'Weekly report',
    scopes: ['usage:read', 'people:read'],
    ratePerMinute: 30,
    expiresInDays: 30,
  });
  const old = await must('POST', '/api/api-keys', {
    name: 'Old script',
    scopes: ['usage:read'],
    expiresInDays: null,
  });
  // The dashboard has been used: its last-used time is set by a real request.
  const used = await fetch(`${BASE}/api/v1/key`, {
    headers: { authorization: `Bearer ${dashboard.secret}` },
  });
  if (used.status !== 200) throw new Error(`the read API did not take the new key: ${used.status}`);
  await must('POST', `/api/api-keys/${old.key.id}/revoke`);
}

async function call(method, p, body) {
  const headers = { accept: 'application/json', cookie };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET')
    Object.assign(headers, csrf ? { 'x-csrf-token': csrf } : { 'x-wardarr-request': '1' });
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, data };
}
async function must(method, p, body) {
  const r = await call(method, p, body);
  if (r.status >= 400) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Two imports of invented history, made through the API like a person would: a file for the first server that is
 * imported (older plays, a few of them already on record), and a file for the second that is left at its preview, so
 * the demo shows both a finished import and the mapping of names. Nothing here names any other product: the files
 * are in Wardarr's own import format.
 */
async function seedImports(ids, get) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  let seed = 23;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const DAY = 86_400_000;
  const now = Date.now();
  const EPISODES = {
    Lanternfall: ['The Dark Coast', 'Lamp Oil', 'The Long Watch', 'Fog Signal'],
    'The Salt Archive': ['Index Cards', 'Water Damage', 'Dated Tomorrow', 'The Ledger'],
  };
  const csv = (rows) =>
    [
      'started_at,user,title,type,show,season,episode,played_seconds,duration_seconds,device,delivery',
      ...rows.map((r) =>
        r.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(','),
      ),
    ].join('\n');
  /** [from, to] days ago; the users and the devices they play on. */
  const make = (count, [from, to], users) => {
    const rows = [];
    for (let i = 0; i < count; i++) {
      const [user, device] = pick(users);
      const at = new Date(now - (to + rand() * (from - to)) * DAY);
      at.setUTCHours(pick([12, 18, 19, 20, 20, 21, 21, 22]), Math.floor(rand() * 60), 0, 0);
      const film = rand() < 0.4;
      const FILMS = [
        ['Sunrise: A Song of Two Humans', 94],
        ['A Trip to the Moon', 13],
        ['The Great Train Robbery', 12],
        ['Nanook of the North', 79],
      ];
      const [filmName, filmMinutes] = pick(FILMS);
      const full = (film ? filmMinutes : 48 + Math.floor(rand() * 10)) * 60;
      // About a quarter of the rows do not say how long it ran, and not every row says how it was delivered.
      const played = rand() < 0.25 ? '' : Math.round(full * (rand() < 0.8 ? 1 : 0.4));
      const delivery = rand() < 0.4 ? '' : pick(['directPlay', 'directPlay', 'directStream', 'converted']);
      if (film) {
        rows.push([at.toISOString(), user, filmName, 'movie', '', '', '', played, full, device, delivery]);
      } else {
        const show = pick(Object.keys(EPISODES));
        const n = Math.floor(rand() * EPISODES[show].length);
        rows.push([
          at.toISOString(),
          user,
          EPISODES[show][n],
          'episode',
          show,
          1,
          n + 1,
          played,
          full,
          device,
          delivery,
        ]);
      }
    }
    return rows;
  };
  // A few plays Wardarr watched itself, written again by the file: they are recognised and skipped.
  const already = db
    .prepare(
      `SELECT user, title, subtitle, media_type AS type, started_at AS at, duration_ms AS dur, client
         FROM stream_history WHERE instance_id = ? AND import_id IS NULL AND started_at < ? ORDER BY started_at LIMIT 7`,
    )
    .all(ids.jellyfin, new Date(now - 250 * DAY).toISOString())
    .map((r) => {
      const m = /^S(\d+)E(\d+) · (.*)$/.exec(r.subtitle ?? '');
      const at = new Date(Date.parse(r.at) + 90_000).toISOString();
      return m
        ? [
            at,
            r.user,
            m[3],
            'episode',
            r.title,
            Number(m[1]),
            Number(m[2]),
            '',
            Math.round(r.dur / 1000),
            r.client,
            '',
          ]
        : [at, r.user, r.title, 'movie', '', '', '', '', Math.round(r.dur / 1000), r.client, ''];
    });
  const first = make(
    150,
    [610, 245],
    [
      ['Mira', 'Living room TV'],
      ['Mira', 'Mira’s phone'],
      ['Jonas', 'Phone'],
      ['Demo', 'Desk'],
      ['Tilda', 'Tablet'],
    ],
  );
  const second = make(
    60,
    [330, 120],
    [
      ['Jonas', 'Phone'],
      ['Lena', 'Living room TV'],
      ['Mira K', 'Mira’s phone'],
      ['guest', 'Browser'],
    ],
  );
  const send = async (server, name, rows) => {
    const res = await fetch(
      `${BASE}/api/history-import/file?server=${encodeURIComponent(server)}&name=${name}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          cookie,
          ...(csrf ? { 'x-csrf-token': csrf } : { 'x-wardarr-request': '1' }),
        },
        body: typeof rows === 'string' ? rows : csv(rows),
      },
    );
    if (res.status !== 201) throw new Error(`import upload: ${res.status}`);
    return (await res.json()).id;
  };
  const settle = async (id, until) => {
    for (let i = 0; i < 100; i++) {
      const job = (await call('GET', `/api/history-import/${id}`)).data;
      if (until.includes(job.status)) return job;
      await sleep(200);
    }
    throw new Error(`import ${id} did not settle`);
  };
  const a = await send(ids.jellyfin, 'plays-two-years.csv', [...first, ...already]);
  await settle(a, ['ready']);
  await must('POST', `/api/history-import/${a}/start`);
  await settle(a, ['done']);
  const b = await send(ids.emby, 'older-plays.csv', second);
  await settle(b, ['ready']);
  // A file whose dates are written day first, with a byte order mark and semicolons: no row can be read yet.
  const c = await send(
    ids.emby,
    'day-first.csv',
    '\ufeffstarted_at;user;title;played_seconds\n05/03/2024 20:11;Jonas;Example Film;3600\n',
  );
  await settle(c, ['setup']);
  await get('/api/history-import');
  await get('/api/history-import/coverage');
  await get(`/api/history-import/${a}`);
  await get(`/api/history-import/${b}`);
  await get(`/api/history-import/${c}`);
  db.close();
}

/**
 * Up and down changes of the invented indexers over the last 30 days, written
 * straight into the database: Wardarr only records them while it runs.
 */
function seedIndexerStatus(instanceId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const insert = db.prepare(
    'INSERT INTO indexer_status_log (instance_id, indexer_id, indexer_name, at, failing) VALUES (?, ?, ?, ?, ?)',
  );
  db.transaction(() => {
    for (const c of indexerStatusChanges())
      insert.run(instanceId, c.indexerId, c.name, c.at, c.failing ? 1 : 0);
  })();
  db.close();
}

/**
 * Plays from the last months, written straight into the database: Wardarr
 * only records plays while it runs, and the demo should show some history.
 * Deterministic, so a new capture changes as little as possible.
 */
function seedStreamHistory(instanceId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const EPISODES = {
    Lanternfall: [
      'The Dark Coast',
      'Lamp Oil',
      'The Long Watch',
      'Fog Signal',
      'Keeper’s Log',
      'Spring Tide',
    ],
    'The Salt Archive': [
      'Index Cards',
      'Water Damage',
      'Dated Tomorrow',
      'The Ledger',
      'Low Shelves',
      'Return Address',
    ],
    'Kestrel Station': ['Pressure Drop', 'Isobars', 'Night Reading'],
  };
  const MINUTES = { sunrise: 94, moon: 13, train: 12, orphans: 150, nanook: 79 };
  const users = [
    ['Mira', 'Jellyfin Web', false, '1080p'],
    ['Jonas', 'Jellyfin Android', true, '720p'],
    ['Demo', 'Jellyfin Media Player', false, '4K'],
    ['Mira', 'Jellyfin for Android TV', false, '1080p'],
  ];
  const insert = db.prepare(
    `INSERT INTO stream_history (id, instance_id, session_id, user, title, subtitle, media_type, started_at,
       last_seen_at, ended_at, played_ms, duration_ms, progress, transcoding, resolution, client)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = Date.now();
  const rows = [];
  for (let i = 0; i < 215; i++) {
    // Most plays in recent weeks, a few going back a year.
    // The last three weeks are the busiest, so the evenings overlap now and then.
    const daysAgo =
      i >= 150 ? 1 + Math.floor(rand() * 21) : 1 + Math.floor(rand() * (rand() < 0.6 ? 40 : 360));
    // Evenings most, weekend afternoons too, rarely at night.
    const day = new Date(now - daysAgo * 86_400_000);
    const weekend = day.getUTCDay() === 0 || day.getUTCDay() === 6;
    const hours = weekend
      ? [11, 13, 14, 15, 16, 17, 19, 20, 20, 21, 21, 22]
      : [7, 12, 18, 19, 20, 20, 21, 21, 21, 22, 22, 23];
    day.setUTCHours(pick(hours), Math.floor(rand() * 60), 0, 0);
    // A time later today has not happened yet: the same time yesterday did, and plays do not pile up at "now".
    const start = day.getTime() > now - 3_600_000 ? day.getTime() - 86_400_000 : day.getTime();
    // The extra evenings are watched on the desk PC, which mostly plays directly: they add load to the evenings
    // and leave what the Devices page finds (which client makes the server convert) as it was.
    const chosen = pick(users);
    const [user, client, transcoding, resolution] = i >= 150 ? users[2] : chosen;
    const isFilm = rand() < 0.45;
    let title;
    let subtitle = null;
    let minutes;
    if (isFilm) {
      const f = pick(FILMS.filter((x) => x.inLibrary || daysAgo < 20));
      title = f.title;
      minutes = MINUTES[f.key];
    } else {
      title = pick(Object.keys(EPISODES));
      const n = Math.floor(rand() * EPISODES[title].length);
      subtitle = `S01E${String(n + 1).padStart(2, '0')} · ${EPISODES[title][n]}`;
      minutes = 48 + Math.floor(rand() * 10);
    }
    const progress = rand() < 0.8 ? 100 : 20 + Math.floor(rand() * 70);
    const played = Math.round((minutes * 60_000 * progress) / 100);
    const end = new Date(start + played).toISOString();
    rows.push([
      instanceId,
      `demo-${i}`,
      user,
      title,
      subtitle,
      isFilm ? 'movie' : 'episode',
      new Date(start).toISOString(),
      end,
      end,
      played,
      minutes * 60_000,
      progress,
      transcoding ? 1 : 0,
      resolution,
      client,
    ]);
  }
  // Titles that were started and never finished by anyone: the catalog's
  // third report. [title, episode, viewer, percent watched, minutes in all, days ago]
  const GIVEN_UP = [
    ['Monsieur Beaucaire', null, 'Mira', 22, 118, 61],
    ['Monsieur Beaucaire', null, 'Jonas', 31, 118, 34],
    ['Way Down East', null, 'Jonas', 12, 145, 18],
    ['Nosferatu', null, 'Demo', 48, 94, 95],
    ['Harbour Lights', 'S01E01 · Pilot', 'Mira', 40, 44, 52],
    ['Harbour Lights', 'S01E01 · Pilot', 'Jonas', 25, 44, 47],
    ['Harbour Lights', 'S01E01 · Pilot', 'Demo', 35, 44, 29],
    ['Meridian Row', 'S01E02 · Second Bell', 'Mira', 55, 51, 120],
    ['The Quiet Cartographers', 'S01E01 · Blank Margins', 'Jonas', 18, 56, 76],
  ];
  GIVEN_UP.forEach(([title, subtitle, user, progress, minutes, daysAgo], i) => {
    const start = now - daysAgo * 86_400_000 - 20 * 3_600_000 - i * 600_000;
    const played = Math.round((minutes * 60_000 * progress) / 100);
    const end = new Date(start + played).toISOString();
    rows.push([
      instanceId,
      `demo-given-up-${i}`,
      user,
      title,
      subtitle,
      subtitle ? 'episode' : 'movie',
      new Date(start).toISOString(),
      end,
      end,
      played,
      minutes * 60_000,
      progress,
      0,
      '1080p',
      'Jellyfin Web',
    ]);
  });
  // More plays of titles the catalog holds, spread over more than a year: the longest report needs a
  // history to stand on, and nearly every play must find its title (95% for "certain").
  let lcg = 11;
  const spread = () => ((lcg = (lcg * 48271) % 2147483647) - 1) / 2147483646;
  const EXTRA = [
    ...Array.from({ length: 640 }, () => ['The Salt Archive', 2 + Math.floor(spread() * 350)]),
    ...Array.from({ length: 24 }, () => ['Lanternfall', 2 + Math.floor(spread() * 62)]),
    ['Sunrise: A Song of Two Humans', 410],
  ];
  EXTRA.forEach(([title, daysAgo], i) => {
    const film = title === 'Sunrise: A Song of Two Humans';
    const n = i % 6;
    const start = now - daysAgo * 86_400_000 - 19 * 3_600_000 - i * 60_000;
    const minutes = film ? 94 : 50;
    const end = new Date(start + minutes * 60_000).toISOString();
    rows.push([
      instanceId,
      `demo-extra-${i}`,
      film ? 'Jonas' : ['Mira', 'Jonas', 'Demo'][i % 3],
      title,
      film ? null : `S01E0${n + 1} · ${EPISODES[title][n]}`,
      film ? 'movie' : 'episode',
      new Date(start).toISOString(),
      end,
      end,
      minutes * 60_000,
      minutes * 60_000,
      100,
      0,
      '1080p',
      'Jellyfin Web',
    ]);
  });
  // History lists newest first by id: insert oldest first and keep the plays
  // Wardarr already saw (the sessions running now) on top.
  rows.sort((a, b) => a[6].localeCompare(b[6]));
  db.prepare('UPDATE stream_history SET id = id + 100000').run();
  // The minutes the server already measured for those sessions follow their plays.
  db.prepare('UPDATE stream_samples SET play_id = play_id + 100000').run();
  rows.forEach((row, i) => insert.run(i + 1, ...row));
  // Four invented players, each with its own habits: what its plays are made of decides what the
  // media server has to convert for it (see `scenarioFor`).
  const PLAYERS = {
    'Jellyfin Web': { device: 'Mira laptop', platform: 'Web', key: 'demo-laptop' },
    'Jellyfin Android': { device: 'Jonas phone', platform: 'Android', key: 'demo-phone' },
    'Jellyfin Media Player': { device: 'Desk PC', platform: 'Windows', key: 'demo-desk' },
    'Jellyfin for Android TV': { device: 'Living room TV', platform: 'Android TV', key: 'demo-tv' },
  };
  const addDevice = db.prepare(
    `INSERT INTO stream_devices (instance_id, device_key, name, client, platform, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const deviceRef = {};
  const firstPlay = rows[0][6];
  for (const [client, p] of Object.entries(PLAYERS))
    deviceRef[client] = Number(
      addDevice.run(
        instanceId,
        `id:${p.key}`,
        p.device,
        client,
        p.platform,
        firstPlay,
        new Date(now).toISOString(),
      ).lastInsertRowid,
    );
  const addItem = db.prepare(
    `INSERT INTO stream_items (instance_id, item_key, media_type, title, grandparent_title) VALUES (?, ?, ?, ?, ?)`,
  );
  const itemRef = {};
  // A film is the same item to the history as to the catalog: the media server's own id.
  const FILM_KEYS = {
    'Sunrise: A Song of Two Humans': 'film-sunrise',
    'A Trip to the Moon': 'film-moon',
    'Orphans of the Storm': 'film-orphans',
  };
  const item = (title, film) =>
    (itemRef[title] ??= Number(
      addItem.run(
        instanceId,
        film ? (FILM_KEYS[title] ?? `demo-${title}`) : `demo-${title}`,
        film ? 'movie' : 'episode',
        title,
        film ? null : title,
      ).lastInsertRowid,
    ));
  // What each play was and how it reached the player, as the media server would have told it (invented).
  const scenarioFor = (client, r) => {
    const pick100 = Math.floor(r * 100);
    switch (client) {
      case 'Jellyfin Web':
        // A browser cannot decode HEVC and does not like E-AC-3.
        if (pick100 < 45) return { method: 'directPlay', video: 'h264', audio: 'aac', container: 'mp4' };
        if (pick100 < 62) return { method: 'directStream', video: 'h264', audio: 'aac', container: 'mkv' };
        if (pick100 < 88)
          return {
            method: 'videoTranscode',
            video: 'hevc',
            videoOut: 'h264',
            audio: 'eac3',
            container: 'mkv',
            source: 18000,
          };
        return { method: 'audioTranscode', video: 'h264', audio: 'eac3', audioOut: 'aac', container: 'mkv' };
      case 'Jellyfin Android':
        // A phone on mobile data: a low quality limit, and subtitles drawn into the picture.
        if (pick100 < 25) return { method: 'directPlay', video: 'h264', audio: 'aac', container: 'mp4' };
        if (pick100 < 40) return { method: 'directStream', video: 'h264', audio: 'aac', container: 'mkv' };
        if (pick100 < 72)
          return {
            method: 'videoTranscode',
            video: 'h264',
            videoOut: 'h264',
            audio: 'aac',
            container: 'mp4',
            source: 9000,
            sent: 2500,
          };
        return {
          method: 'videoTranscode',
          video: 'h264',
          videoOut: 'h264',
          audio: 'aac',
          container: 'mkv',
          subtitles: 'burned',
          source: 8000,
          sent: 4000,
        };
      case 'Jellyfin Media Player':
        // A desktop with an SDR screen: 4K HDR10 files are turned into SDR now and then.
        if (pick100 < 84)
          return {
            method: 'directPlay',
            video: 'hevc',
            audio: 'eac3',
            container: 'mkv',
            hdr: 'hdr10',
            source: 24000,
          };
        return {
          method: 'videoTranscode',
          video: 'hevc',
          videoOut: 'hevc',
          audio: 'eac3',
          container: 'mkv',
          hdr: 'hdr10',
          tonemapped: true,
          source: 24000,
          sent: 14000,
        };
      default:
        // A television that plays H.264 without trouble but not HEVC, and reports less when it is unsure.
        if (pick100 < 44) return { method: 'directPlay', video: 'h264', audio: 'aac', container: 'mp4' };
        if (pick100 < 54) return { method: 'directStream', video: 'h264', audio: 'ac3', container: 'mkv' };
        if (pick100 < 82)
          return {
            method: 'videoTranscode',
            video: 'hevc',
            videoOut: 'h264',
            audio: 'ac3',
            container: 'mkv',
            hdr: pick100 < 70 ? 'hdr10' : null,
            tonemapped: pick100 < 70,
            source: 20000,
          };
        if (pick100 < 90)
          return {
            method: 'audioTranscode',
            video: 'h264',
            audio: 'truehd',
            audioOut: 'ac3',
            container: 'mkv',
          };
        // The same sound codec on both sides: the server only changed the channels.
        if (pick100 < 92)
          return {
            method: 'audioTranscode',
            video: 'h264',
            audio: 'aac',
            audioOut: 'aac',
            container: 'mkv',
          };
        // The server converted and did not say to what.
        return { method: 'videoTranscode', video: 'hevc', audio: 'ac3', container: 'mkv', source: 15000 };
    }
  };
  const detailRow = db.prepare(
    `UPDATE stream_history SET play_method = ?, source_kbps = ?, peak_kbps = ?, container = ?, video_codec = ?,
       audio_codec = ?, audio_channels = ?, subtitles = ?, hdr = ?, library = ?, address = ?, transcoding = ?,
       video_codec_out = ?, audio_codec_out = ?, tonemapped = ?, client = ?, device_ref = ?, item_ref = ?,
       geo_kind = ? WHERE id = ?`,
  );
  const sample = db.prepare(
    'INSERT INTO stream_samples (play_id, minute, kbps, state, method) VALUES (?, ?, ?, 0, ?)',
  );
  const CODES = { directPlay: 0, directStream: 1, audioTranscode: 2, videoTranscode: 3 };
  let plain = 0;
  rows.forEach((row, i) => {
    const [, , user, title, subtitle, , startedAt, , , played, , , , , client] = row;
    const film = subtitle === null;
    // The plays that give the catalog its history are plain direct plays. They take no part in the
    // draws and counts below, so the conversion figures of Quality and People stay what they were.
    const catalogPlay = /^demo-(extra|given-up)-/.test(String(row[1]));
    const k = catalogPlay ? 0 : plain++;
    const s = catalogPlay
      ? { method: 'directPlay', video: 'h264', audio: 'aac', container: 'mp4' }
      : scenarioFor(client, rand());
    const source = s.source ?? { '4K': 24000, '1080p': 8000, '720p': 4000 }[row[13]] ?? 6000;
    const converted = s.method === 'videoTranscode' || s.method === 'audioTranscode';
    const sent = s.sent ?? (s.method === 'videoTranscode' ? Math.round(source / 3) : source);
    detailRow.run(
      s.method,
      source,
      sent,
      s.container,
      s.video,
      s.audio,
      s.audio === 'aac' ? 2 : 6,
      s.subtitles ?? (k % 5 === 0 ? 'external' : 'none'),
      s.hdr ?? null,
      film ? 'Films' : 'Shows',
      // Documentation ranges only: one home address per viewer, one visitor.
      user === 'Jonas' ? `198.51.100.${10 + (k % 3)}` : '192.0.2.20',
      converted ? 1 : 0,
      s.videoOut ?? null,
      s.audioOut ?? null,
      s.tonemapped ? 1 : s.method === 'videoTranscode' ? 0 : null,
      PLAYERS[client].device,
      deviceRef[client],
      item(title, film),
      // The phone is on mobile data; every other player sits in the home network.
      client === 'Jellyfin Android' ? 'public' : 'private',
      i + 1,
    );
    // One measurement per minute, as the recorder writes them: a converted play often starts direct
    // and is converted a few minutes in.
    const minutes = Math.round(played / 60_000);
    const first = Math.floor(Date.parse(startedAt) / 60_000);
    const lateAt = converted && s.method === 'videoTranscode' && k % 3 === 0 ? 4 : 0;
    for (let m = 0; m < minutes; m++)
      sample.run(i + 1, first + m, m < lateAt ? source : sent, m < lateAt ? 0 : CODES[s.method]);
  });
  // The same fold as the recorder's hourly roll-up, then the minutes older than two weeks go.
  const currentHour = Math.floor(now / 3_600_000);
  db.exec(`
    INSERT INTO stream_hourly (instance_id, hour, direct_play_min, direct_stream_min, transcode_min,
      buffering_min, kbps_sum, kbps_n, peak_kbps, peak_streams, peak_total_kbps, away_peak_kbps, home_kbps_sum,
      home_kbps_n)
    SELECT instance_id, minute / 60, SUM(direct_play), SUM(direct_stream), SUM(transcode), 0, SUM(kbps_sum),
      SUM(kbps_n), MAX(peak), MAX(streams),
      CASE WHEN SUM(kbps_n) > 0 THEN MAX(kbps_sum) END, CASE WHEN SUM(kbps_n) > 0 THEN MAX(away) END,
      CASE WHEN SUM(kbps_n) > 0 THEN SUM(home) END, CASE WHEN SUM(kbps_n) > 0 THEN SUM(home_n) END
    FROM (
      SELECT h.instance_id AS instance_id, s.minute AS minute, COUNT(*) AS streams,
        COALESCE(SUM(s.method = 0), 0) AS direct_play, COALESCE(SUM(s.method = 1), 0) AS direct_stream,
        COALESCE(SUM(s.method >= 2), 0) AS transcode, COALESCE(SUM(s.kbps), 0) AS kbps_sum,
        COUNT(s.kbps) AS kbps_n, COALESCE(MAX(s.kbps), 0) AS peak,
        COALESCE(SUM(CASE WHEN h.geo_kind IN ('private', 'loopback') THEN 0 ELSE s.kbps END), 0) AS away,
        COALESCE(SUM(CASE WHEN h.geo_kind IN ('private', 'loopback') THEN s.kbps END), 0) AS home,
        COUNT(CASE WHEN h.geo_kind IN ('private', 'loopback') THEN s.kbps END) AS home_n
      FROM stream_samples s JOIN stream_history h ON h.id = s.play_id
      WHERE s.minute < ${currentHour * 60}
      GROUP BY h.instance_id, s.minute
    ) GROUP BY instance_id, minute / 60`);
  db.prepare('DELETE FROM stream_samples WHERE minute < ?').run(
    Math.floor((now - 14 * 86_400_000) / 3_600_000) * 60,
  );
  db.close();
}

/**
 * A second, young media server: connected 41 days ago, with a few weeks of
 * plays of its own. Wardarr has not watched it long enough for the longer
 * reports, and the catalog says so instead of judging it.
 */
function seedAnnexHistory(instanceId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const now = Date.now();
  db.prepare('UPDATE instances SET created_at = ? WHERE id = ?').run(
    new Date(now - 41 * 86_400_000).toISOString(),
    instanceId,
  );
  const insert = db.prepare(
    `INSERT INTO stream_history (instance_id, session_id, user, title, subtitle, media_type, started_at,
       last_seen_at, ended_at, played_ms, duration_ms, progress, transcoding, resolution, client)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // One account of its own: the People page matches names across servers, and this one stays apart.
  const people = ['Guest'];
  const plays = [
    ...ANNEX_PLAYED.films.flatMap((title, f) => [0, 1, 2].map((k) => [title, null, 'movie', f * 3 + k])),
    ...[0, 1, 2, 3, 4, 5].map((n) => [
      ANNEX_PLAYED.shows[0],
      `S01E0${n + 1} · Episode ${n + 1}`,
      'episode',
      20 + n,
    ]),
  ];
  plays.forEach(([title, subtitle, type, n], i) => {
    const minutes = type === 'movie' ? 95 + (n % 5) * 8 : 50;
    // One play in four is given up halfway; the rest are watched to the end.
    const progress = i % 4 === 3 ? 35 + (i % 3) * 15 : 100;
    const start = now - (1 + ((n * 7 + i * 3) % 37)) * 86_400_000 - (i % 5) * 3_600_000;
    const played = Math.round((minutes * 60_000 * progress) / 100);
    const end = new Date(start + played).toISOString();
    insert.run(
      instanceId,
      `annex-${i}`,
      people[(n + i) % people.length],
      title,
      subtitle,
      type,
      new Date(start).toISOString(),
      end,
      end,
      played,
      minutes * 60_000,
      progress,
      0,
      '1080p',
      'Jellyfin Web',
    );
  });
  db.close();
}

/**
 * People who watch on two servers: a second server (Emby) with plays of its own, and
 * devices for the plays the first one already has. Mira signs in as "mira.k" there
 * (Seerr knows both names), Jonas as "jonas" on the same phone and home address, and
 * two different people are both called Sam. All names and addresses are invented
 * (documentation ranges). Deterministic, like the rest.
 */
function seedPeople(jellyfinId, embyId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const now = Date.now();
  const stamp = new Date(now).toISOString();
  const device = (instanceId, key, name, client, platform) => {
    db.prepare(
      `INSERT OR IGNORE INTO stream_devices (instance_id, device_key, name, client, platform, app_version,
         first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, '1.0', ?, ?)`,
    ).run(instanceId, `id:${key}`, name, client, platform, stamp, stamp);
    return db
      .prepare('SELECT id FROM stream_devices WHERE instance_id = ? AND device_key = ?')
      .get(instanceId, `id:${key}`).id;
  };
  // The plays the first server already has get the devices they were played on.
  const mine = (instanceId, user, ref) =>
    db
      .prepare('UPDATE stream_history SET device_ref = ? WHERE instance_id = ? AND user = ? AND id < 100000')
      .run(ref, instanceId, user);
  const phone = device(jellyfinId, 'demo-phone-mira', 'Mira’s phone', 'Jellyfin Android', 'Android');
  const tv = device(jellyfinId, 'demo-device-1', 'Living room TV', 'Jellyfin Web', 'Web');
  mine(jellyfinId, 'Mira', tv);
  db.prepare(
    `UPDATE stream_history SET device_ref = ? WHERE instance_id = ? AND user = 'Mira' AND id < 100000 AND id % 5 < 2`,
  ).run(phone, jellyfinId);
  mine(jellyfinId, 'Jonas', device(jellyfinId, 'demo-device-2', 'Phone', 'Jellyfin Android', 'Android'));
  mine(jellyfinId, 'Demo', device(jellyfinId, 'demo-device-3', 'Desk', 'Jellyfin Media Player', 'Windows'));

  const insert = db.prepare(
    `INSERT INTO stream_history (instance_id, session_id, user, title, subtitle, media_type, started_at,
       last_seen_at, ended_at, played_ms, duration_ms, progress, transcoding, resolution, client, address,
       device_ref, play_method, library, source_kbps, geo_kind)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'directPlay', ?, ?, ?)`,
  );
  const SHOWS = ['Lanternfall', 'The Salt Archive', 'Kestrel Station'];
  // [server, user, plays, device, client, address, weekday hours, weekend hours]
  const WORKDAY = [7, 8, 12, 13, 18, 19];
  const EVENING = [19, 20, 20, 21, 21, 22];
  const PEOPLE = [
    [
      jellyfinId,
      'Sam',
      18,
      device(jellyfinId, 'demo-sam-tablet', 'Tablet', 'Jellyfin iOS', 'iOS'),
      'Jellyfin iOS',
      '203.0.113.60',
      EVENING,
      EVENING,
    ],
    [
      embyId,
      'mira.k',
      34,
      device(embyId, 'demo-phone-mira', 'Mira’s phone', 'Emby for Android', 'Android'),
      'Emby for Android',
      '192.0.2.20',
      WORKDAY,
      [11, 14, 15],
    ],
    [
      embyId,
      'jonas',
      22,
      device(embyId, 'demo-device-2', 'Phone', 'Emby for Android', 'Android'),
      'Emby for Android',
      '198.51.100.11',
      EVENING,
      [14, 15, 16, 20],
    ],
    [
      embyId,
      'Lena',
      28,
      device(embyId, 'demo-lena-tv', 'Bedroom TV', 'Emby for Android TV', 'Android TV'),
      'Emby for Android TV',
      '203.0.113.88',
      EVENING,
      [10, 11, 15, 16],
    ],
    [
      embyId,
      'Tobi',
      12,
      device(embyId, 'demo-tobi-laptop', 'Laptop', 'Emby Web', 'Web'),
      'Emby Web',
      '203.0.113.99',
      EVENING,
      [13, 14, 21],
    ],
    [
      embyId,
      'Sam',
      14,
      device(embyId, 'demo-sam-desktop', 'Desktop', 'Emby Web', 'Web'),
      'Emby Web',
      '198.51.100.70',
      [22, 23],
      [22, 23],
    ],
  ];
  let n = 0;
  db.transaction(() => {
    for (const [instanceId, user, plays, ref, client, address, weekday, weekend] of PEOPLE) {
      for (let i = 0; i < plays; i++) {
        const daysAgo = 1 + Math.floor(rand() * (rand() < 0.7 ? 28 : 300));
        const day = new Date(now - daysAgo * 86_400_000);
        const end = day.getUTCDay() === 0 || day.getUTCDay() === 6;
        day.setUTCHours(pick(end ? weekend : weekday), Math.floor(rand() * 60), 0, 0);
        const start = Math.min(day.getTime(), now - 3_600_000);
        const film = rand() < 0.5;
        const minutes = film ? 80 + Math.floor(rand() * 20) : 48 + Math.floor(rand() * 10);
        const played = minutes * 60_000;
        const stop = new Date(start + played).toISOString();
        const title = film ? pick(FILMS).title : pick(SHOWS);
        insert.run(
          instanceId,
          `demo-people-${n++}`,
          user,
          title,
          film ? null : `S01E0${1 + Math.floor(rand() * 6)}`,
          film ? 'movie' : 'episode',
          new Date(start).toISOString(),
          stop,
          stop,
          played,
          played,
          100,
          '1080p',
          client,
          address,
          ref,
          film ? 'Films' : 'Shows',
          // The file's own rate, which is all this server says about a play.
          film ? 7200 : 4800,
          // Visitors (203.0.113.x) are outside; the family's own addresses are the home network.
          address.startsWith('203.0.113.') ? 'public' : 'private',
        );
      }
    }
    // The history lists newest first by id, so every play that is not running now is numbered by its start.
    const rows = db.prepare('SELECT id FROM stream_history WHERE id < 100000 ORDER BY started_at, id').all();
    db.prepare('UPDATE stream_history SET id = id + 200000 WHERE id < 100000').run();
    const renumber = db.prepare('UPDATE stream_history SET id = ? WHERE id = ?');
    rows.forEach((r, i) => renumber.run(i + 1, r.id + 200000));
  })();
  db.close();
}

/**
 * History lists newest first by id, so every play that is not running now is numbered by its start. The
 * per-minute samples follow their play to its new number.
 */
function renumberPlays(db) {
  const rows = db
    .prepare('SELECT id FROM stream_history WHERE id < 100000 OR id >= 200000 ORDER BY started_at, id')
    .all();
  db.prepare('UPDATE stream_history SET id = id + 1000000 WHERE id < 100000 OR id >= 200000').run();
  db.prepare(
    'UPDATE stream_samples SET play_id = play_id + 1000000 WHERE play_id < 100000 OR play_id >= 200000',
  ).run();
  const play = db.prepare('UPDATE stream_history SET id = ? WHERE id = ?');
  const sample = db.prepare('UPDATE stream_samples SET play_id = ? WHERE play_id = ?');
  rows.forEach((r, i) => {
    play.run(i + 1, r.id + 1000000);
    sample.run(i + 1, r.id + 1000000);
  });
}

/**
 * Devices with a story each, for People → Devices (all invented): a television that makes the server
 * convert most of what it plays (the one bad client), a tablet that three people use, a new device, a
 * phone with too few plays to judge, and a screen whose server never says how it was delivered. Their
 * plays carry the details a media server reports, and the last two weeks carry per-minute samples, so
 * the page shows both exact minutes and estimates.
 */
function seedDevices(jellyfinId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  let seed = 23;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const now = Date.now();
  const DAY = 86_400_000;
  const addDevice = db.prepare(
    `INSERT INTO stream_devices (instance_id, device_key, name, client, platform, app_version, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, '1.0', ?, ?)`,
  );
  const device = (key, name, client, platform, firstSeenDaysAgo) =>
    Number(
      addDevice.run(
        jellyfinId,
        `id:${key}`,
        name,
        client,
        platform,
        new Date(now - firstSeenDaysAgo * DAY).toISOString(),
        new Date(now).toISOString(),
      ).lastInsertRowid,
    );
  const insert = db.prepare(
    `INSERT INTO stream_history (id, instance_id, session_id, user, title, subtitle, media_type, started_at, last_seen_at,
       ended_at, played_ms, duration_ms, progress, transcoding, resolution, client, address, device_ref, play_method,
       source_kbps, peak_kbps, container, video_codec, audio_codec, audio_channels, subtitles, hdr, library,
       video_codec_out, audio_codec_out, tonemapped)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Films', ?, ?, ?)`,
  );
  const sample = db.prepare(
    'INSERT INTO stream_samples (play_id, minute, kbps, state, method) VALUES (?, ?, ?, 0, ?)',
  );
  const CODES = { directPlay: 0, directStream: 1, audioTranscode: 2, videoTranscode: 3 };
  let n = 0;
  const added = [];
  /** One play: `s` says how it was delivered, `o` who played it, when and where. */
  const play = (ref, client, o, s) => {
    const day = new Date(now - o.daysAgo * DAY);
    day.setUTCHours(pick([18, 19, 20, 20, 21, 21, 22]), Math.floor(rand() * 60), 0, 0);
    const start = Math.min(day.getTime(), now - 3_600_000);
    const film = rand() < 0.6;
    const minutes = s.minutes ?? (film ? 85 + Math.floor(rand() * 15) : 45 + Math.floor(rand() * 10));
    const played = minutes * 60_000;
    const stop = new Date(start + played).toISOString();
    const method = s.method ?? null;
    const converted = method === 'videoTranscode' || method === 'audioTranscode';
    const source = s.source ?? 8000;
    const sent = s.sent ?? (method === 'videoTranscode' ? Math.round(source / 3) : source);
    const title = film ? pick(FILMS).title : pick(['Lanternfall', 'The Salt Archive', 'Kestrel Station']);
    const id = 200_000 + n;
    insert.run(
      id,
      jellyfinId,
      `demo-devices-${n++}`,
      o.user,
      title,
      film ? null : `S01E0${1 + Math.floor(rand() * 6)}`,
      film ? 'movie' : 'episode',
      new Date(start).toISOString(),
      stop,
      stop,
      played,
      played,
      converted ? 1 : 0,
      s.resolution ?? '1080p',
      client,
      o.address,
      ref,
      method,
      method === null ? null : source,
      method === null ? null : sent,
      s.container ?? null,
      s.video ?? null,
      s.audio ?? null,
      s.audio ? (s.audio === 'aac' ? 2 : 6) : null,
      s.subtitles ?? 'none',
      s.hdr ?? null,
      s.videoOut ?? null,
      s.audioOut ?? null,
      s.tonemapped ? 1 : method === 'videoTranscode' ? 0 : null,
    );
    added.push({ id, start, minutes, method, source, sent, late: s.late ?? 0 });
  };

  // The bad client: an Android TV that cannot decode HEVC, used by two people.
  const guest = device('demo-guest-tv', 'Guest room TV', 'Jellyfin for Android TV', 'Android TV', 210);
  for (let i = 0; i < 30; i++) {
    const o = {
      user: i % 4 === 3 ? 'Sam' : 'Demo',
      daysAgo: 1 + Math.floor((i * 28) / 30),
      address: '192.0.2.31',
    };
    const r = i % 15;
    if (r < 12 && i % 10 !== 9)
      play(guest, 'Jellyfin for Android TV', o, {
        method: 'videoTranscode',
        video: 'hevc',
        videoOut: 'h264',
        audio: 'ac3',
        container: 'mkv',
        resolution: '4K',
        hdr: i % 3 === 0 ? null : 'hdr10',
        source: 22000,
        sent: 6000,
        late: i % 4 === 0 ? 3 : 0,
      });
    else if (r === 12)
      play(guest, 'Jellyfin for Android TV', o, {
        method: 'audioTranscode',
        video: 'h264',
        audio: 'truehd',
        audioOut: 'ac3',
        container: 'mkv',
      });
    else if (r === 13)
      play(guest, 'Jellyfin for Android TV', o, {
        method: 'directStream',
        video: 'h264',
        audio: 'aac',
        container: 'mkv',
      });
    else
      play(guest, 'Jellyfin for Android TV', o, {
        method: 'directPlay',
        video: 'h264',
        audio: 'aac',
        container: 'mp4',
      });
  }

  // Used by three people from three addresses; burns subtitles in now and then.
  const tablet = device('demo-kitchen-tablet', 'Kitchen tablet', 'Jellyfin iOS', 'iOS', 160);
  const family = [
    ['Mira', '192.0.2.20'],
    ['Jonas', '198.51.100.11'],
    ['Sam', '203.0.113.60'],
  ];
  for (let i = 0; i < 15; i++) {
    const [user, address] = family[i % 3];
    const o = { user, address, daysAgo: 1 + ((i * 7) % 26) };
    if (i % 5 === 4)
      play(tablet, 'Jellyfin iOS', o, {
        method: 'videoTranscode',
        video: 'h264',
        videoOut: 'h264',
        audio: 'aac',
        container: 'mkv',
        subtitles: 'burned',
        source: 6000,
        sent: 3500,
        minutes: 42,
      });
    else
      play(tablet, 'Jellyfin iOS', o, {
        method: 'directPlay',
        video: 'h264',
        audio: 'aac',
        container: 'mp4',
      });
  }

  // New in the last days, and plays everything directly.
  const fire = device('demo-bedroom-fire', 'Bedroom Fire TV', 'Jellyfin for Android TV', 'Fire OS', 3);
  for (let i = 0; i < 6; i++)
    play(
      fire,
      'Jellyfin for Android TV',
      { user: 'Demo', daysAgo: i % 3, address: '192.0.2.20' },
      {
        method: 'directPlay',
        video: 'hevc',
        audio: 'eac3',
        container: 'mkv',
        resolution: '4K',
        hdr: 'hdr10',
      },
    );

  // Too few plays to judge, two of them converted.
  const visitor = device('demo-visitor-phone', 'Visitor phone', 'Jellyfin Android', 'Android', 9);
  for (let i = 0; i < 3; i++)
    play(
      visitor,
      'Jellyfin Android',
      { user: 'Sam', daysAgo: 5 + i, address: '203.0.113.60' },
      i === 2
        ? { method: 'directPlay', video: 'h264', audio: 'aac', container: 'mp4' }
        : {
            method: 'videoTranscode',
            video: 'hevc',
            videoOut: 'h264',
            audio: 'aac',
            container: 'mkv',
            source: 16000,
          },
    );

  // A player whose server never says how a stream was delivered.
  const garage = device('demo-garage-screen', 'Garage screen', 'Jellyfin Web', 'Web', 120);
  for (let i = 0; i < 7; i++)
    play(
      garage,
      'Jellyfin Web',
      { user: 'Demo', daysAgo: 2 + i * 3, address: '192.0.2.20' },
      { method: null },
    );

  db.transaction(() => {
    // Per-minute samples for the last two weeks, as the recorder writes them.
    for (const p of added) {
      if (p.method === null || p.start < now - 13 * DAY) continue;
      const firstMinute = Math.floor(p.start / 60_000);
      for (let m = 0; m < p.minutes; m++)
        sample.run(p.id, firstMinute + m, m < p.late ? p.source : p.sent, m < p.late ? 0 : CODES[p.method]);
    }
    renumberPlays(db);
    // A device was first seen when its first play started, not when the demo was recorded: only the
    // devices made new on purpose above are new.
    db.exec(`UPDATE stream_devices SET first_seen_at = MIN(first_seen_at, COALESCE(
      (SELECT MIN(started_at) FROM stream_history WHERE device_ref = stream_devices.id), first_seen_at))`);
  })();
  db.close();
}

/**
 * Where the plays came from, as the location lookup would have stored it: invented towns at plausible
 * points (the documentation address ranges are in no real database), one person seen in two places at
 * once, a play from a hosting network, from a shared address, and the oldest plays without a place.
 * Towns are cleared after 90 days, as the daily clean-up does; the country stays. Deterministic.
 */
function seedPlaces(jellyfinId, embyId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const now = Date.now();
  const set = db.prepare(
    `UPDATE stream_history SET geo_kind = 'public', country = ?, region = ?, city = ?, lat = ?, lon = ?, accuracy_km = ?,
       asn = ?, network = ?, hosting = 0 WHERE address = ? AND (? IS NULL OR user = ?)`,
  );
  const at = (address, user, country, region, city, lat, lon, acc, asn, network) =>
    set.run(country, region, city, lat, lon, acc, asn, network, address, user, user);
  for (const a of ['198.51.100.10', '198.51.100.11', '198.51.100.12'])
    at(a, null, 'DE', 'Example State', 'Lindenau', 52.44, 13.18, 15, 64496, 'Example Fibre GmbH');
  at('192.0.2.20', 'Mira', 'PT', 'Example Coast', 'Port Alder', 41.14, -8.62, 20, 64497, 'Example Cable PT');
  at(
    '192.0.2.20',
    'mira.k',
    'PT',
    'Example Coast',
    'Port Alder',
    41.14,
    -8.62,
    20,
    64497,
    'Example Cable PT',
  );
  at(
    '203.0.113.60',
    null,
    'NL',
    'Example Province',
    'Elmhurst',
    52.2,
    5.2,
    30,
    64499,
    'Example Broadband BV',
  );
  // The database knew only the country here.
  at('203.0.113.88', null, 'FR', null, null, null, null, null, 64500, 'Example Telecom SA');
  db.prepare(
    `UPDATE stream_history SET geo_kind = 'public', country = 'NL', hosting = 1, asn = 64498, network = 'Example Hosting BV'
     WHERE address = '203.0.113.99'`,
  ).run();
  // At home: the desk, and one viewer's own network.
  db.prepare(
    `UPDATE stream_history SET geo_kind = 'private' WHERE (address = '192.0.2.20' AND user = 'Demo') OR address = '198.51.100.70'`,
  ).run();
  // A shared address (a VPN mesh) now and then, and a public address the database did not know.
  db.prepare(
    `UPDATE stream_history SET geo_kind = 'cgnat', country = NULL, region = NULL, city = NULL, lat = NULL, lon = NULL,
       accuracy_km = NULL, asn = NULL, network = NULL WHERE user IN ('Jonas', 'jonas') AND id % 7 = 0`,
  ).run();
  db.prepare(
    `UPDATE stream_history SET geo_kind = 'public', country = NULL, region = NULL, city = NULL, lat = NULL, lon = NULL,
       accuracy_km = NULL WHERE user = 'Lena' AND id % 6 = 0`,
  ).run();
  // Mira has a stream open from a second place while her stream at home runs: two of her plays are repeated
  // with the same times, from an invented town in another country.
  const base = db
    .prepare(
      `SELECT * FROM stream_history WHERE instance_id = ? AND user = 'Mira' AND city = 'Port Alder'
       AND started_at < ? AND started_at > ? ORDER BY started_at DESC LIMIT 2`,
    )
    .all(
      jellyfinId,
      new Date(now - 4 * 86_400_000).toISOString(),
      new Date(now - 60 * 86_400_000).toISOString(),
    );
  const dup = db.prepare(
    `INSERT INTO stream_history (instance_id, session_id, user, title, subtitle, media_type, started_at, last_seen_at, ended_at,
       played_ms, duration_ms, progress, resolution, client, address, library, geo_kind, country, region, city, lat, lon,
       accuracy_km, asn, network, hosting)
     VALUES (?, ?, 'Mira', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '203.0.113.140', ?, 'public', 'GB', 'Example Shire', 'Saltmarsh', 51.2,
       -1.1, 25, 64501, 'Example Mobile UK', 0)`,
  );
  base.forEach((r, i) =>
    dup.run(
      jellyfinId,
      `demo-places-${i}`,
      r.title,
      r.subtitle,
      r.media_type,
      r.started_at,
      r.last_seen_at,
      r.ended_at,
      r.played_ms,
      r.duration_ms,
      r.progress,
      r.resolution,
      'Jellyfin Android',
      r.library,
    ),
  );
  // What the daily clean-up does: after 90 days only the country is kept. The oldest plays were recorded
  // before places were looked up at all.
  const day = 86_400_000;
  db.prepare(
    `UPDATE stream_history SET region = NULL, city = NULL, lat = NULL, lon = NULL, accuracy_km = NULL WHERE started_at < ?`,
  ).run(new Date(now - 90 * day).toISOString());
  db.prepare(
    `UPDATE stream_history SET geo_kind = NULL, country = NULL, asn = NULL, network = NULL, hosting = NULL WHERE started_at < ?`,
  ).run(new Date(now - 250 * day).toISOString());
  void embyId;
  db.close();
}

/**
 * Two invented accounts for the Signals page, on top of what the places already hold (Mira in two countries at
 * once, Tobi on a hosting network). Odile has an established home and then, in one afternoon, four devices she
 * never used, all streaming at once; the evening before she was in two countries 45 minutes apart on the same
 * device. Pavel played a few times half a year ago and not since. Documentation addresses and invented towns only.
 */
function seedSignals(jellyfinId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const now = Date.now();
  const DAY = 86_400_000;
  const MIN = 60_000;
  const HOURS = (h) => h * 3_600_000;
  const addDevice = db.prepare(
    `INSERT INTO stream_devices (instance_id, device_key, name, client, platform, app_version, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, '1.0', ?, ?)`,
  );
  const device = (key, name, client, platform, firstSeenAgo) =>
    Number(
      addDevice.run(
        jellyfinId,
        `id:${key}`,
        name,
        client,
        platform,
        new Date(now - firstSeenAgo).toISOString(),
        new Date(now).toISOString(),
      ).lastInsertRowid,
    );
  const insert = db.prepare(
    `INSERT INTO stream_history (instance_id, session_id, user, title, media_type, started_at, last_seen_at, ended_at,
       played_ms, duration_ms, progress, transcoding, resolution, client, address, device_ref, play_method, library,
       geo_kind, country, region, city, lat, lon, accuracy_km, asn, network, hosting)
     VALUES (?, ?, ?, ?, 'movie', ?, ?, ?, ?, ?, 100, 0, '1080p', ?, ?, ?, 'directPlay', 'Films', 'public', ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  );
  const HOME = ['DE', 'Example State', 'Lindenau', 52.44, 13.18, 15, 64496, 'Example Fibre GmbH'];
  const AWAY = ['PT', 'Example Coast', 'Port Alder', 41.14, -8.62, 20, 64497, 'Example Cable PT'];
  const OLD = ['DE', null, null, null, null, null, null, null];
  let n = 0;
  const play = (user, ago, minutes, ref, client, address, where, title) => {
    const start = now - ago;
    const played = minutes * MIN;
    const iso = (t) => new Date(t).toISOString();
    insert.run(
      jellyfinId,
      `demo-signals-${n++}`,
      user,
      title,
      iso(start),
      iso(start + played),
      iso(start + played),
      played,
      played,
      client,
      address,
      ref,
      ...where,
    );
  };
  const FILMS_SEEN = ['The Salt Archive', 'Sunrise: A Song of Two Humans', 'Kestrel Station', 'Lanternfall'];
  db.transaction(() => {
    const tv = device('demo-odile-tv', 'Living room TV', 'Jellyfin Android TV', 'Android TV', 46 * DAY);
    for (let i = 0; i < 14; i++)
      play(
        'Odile',
        (44 - i * 3) * DAY + (i % 3) * HOURS(1),
        80,
        tv,
        'Jellyfin Android TV',
        '198.51.100.40',
        HOME,
        FILMS_SEEN[i % 4],
      );
    // The evening before: Lindenau on the TV, then the same TV in Port Alder 45 minutes after it stopped.
    play('Odile', DAY + 5 * HOURS(1), 60, tv, 'Jellyfin Android TV', '198.51.100.40', HOME, FILMS_SEEN[0]);
    play(
      'Odile',
      DAY + 3 * HOURS(1) + 15 * MIN,
      45,
      tv,
      'Jellyfin Android TV',
      '192.0.2.77',
      AWAY,
      FILMS_SEEN[1],
    );
    // This afternoon: four devices she has not used before, all streaming at once from home.
    [
      ['Tablet', 'Jellyfin iOS', 'iOS'],
      ['Laptop', 'Jellyfin Web', 'Web'],
      ['Hotel TV', 'Jellyfin Android TV', 'Android TV'],
      ['Kitchen display', 'Jellyfin Web', 'Web'],
    ].forEach(([name, client, platform], i) => {
      const ref = device(`demo-odile-${name}`, name, client, platform, 3 * HOURS(1));
      play(
        'Odile',
        2 * HOURS(1) + i * 4 * MIN,
        95,
        ref,
        client,
        '198.51.100.40',
        HOME,
        FILMS_SEEN[(i + 2) % 4],
      );
    });
    // Pavel: a handful of plays 140 to 175 days ago (only the country is kept for those), nothing since.
    const pad = device('demo-pavel', 'Desktop', 'Jellyfin Media Player', 'Windows', 176 * DAY);
    for (const days of [140, 148, 155, 163, 175])
      play('Pavel', days * DAY, 70, pad, 'Jellyfin Media Player', '198.51.100.55', OLD, FILMS_SEEN[days % 4]);
  })();
  db.close();
}

/**
 * Standing is moved by decisions made now, and the demo wants a history that reaches back months. A line is made
 * through the API like any other (so the ledger code is what writes it), then dated back: when it entered the
 * ledger, when the incident happened, and when it ends. A signal's decision date moves with it, and a line that was
 * taken back gets the day it was taken back.
 */
function backdateStanding(lineId, atDaysAgo, happenedDaysAgo, withdrawnDaysAgo = null) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const DAY = 86_400_000;
  const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();
  const row = db
    .prepare('select hold_days, fade_days, signal_id from standing_events where id = ?')
    .get(lineId);
  const occurred = Date.now() - happenedDaysAgo * DAY;
  db.prepare('update standing_events set at = ?, occurred_at = ?, ends_at = ? where id = ?').run(
    iso(atDaysAgo),
    new Date(occurred).toISOString(),
    new Date(occurred + (row.hold_days + row.fade_days) * DAY).toISOString(),
    lineId,
  );
  if (withdrawnDaysAgo !== null)
    db.prepare('update standing_events set withdrawn_at = ? where id = ?').run(iso(withdrawnDaysAgo), lineId);
  if (row.signal_id)
    db.prepare('update signals set status_at = ? where id = ?').run(iso(atDaysAgo), row.signal_id);
  db.close();
}

/**
 * The weeks before the demo: a few invented cases with their whole history (found, asked about, decided,
 * taken back), written straight into the log with earlier dates, because Wardarr only writes it while it runs.
 * Their signals are long gone (pruned), so these show what the log keeps: a short record, and for a
 * confirmed case a copy of its evidence. Two live signals get a note. Names, towns and networks are invented.
 */
function seedViolations() {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const now = Date.now();
  const DAY = 86_400_000;
  const HOUR = 3_600_000;
  const iso = (ago) => new Date(now - ago).toISOString();
  const viewer = (name) => db.prepare('SELECT id FROM viewers WHERE name = ?').get(name)?.id;
  const insert = db.prepare(
    `INSERT INTO violation_events (at, kind, viewer_id, signal_id, rule, from_status, to_status,
       actor_id, actor_name, note, brief, detail, snapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const END = (country, region, city) => ({
    place: `at:${country}|${region}|${city}`,
    level: 'city',
    country,
    region,
    city,
    network: null,
  });
  const play = (id, title, startAgo, minutes, e, device, asn, network) => ({
    id,
    start: iso(startAgo),
    end: iso(startAgo - minutes * 60_000),
    title,
    server: 'Jellyfin',
    device,
    deviceId: null,
    asn,
    place: e.place,
    level: e.level,
    country: e.country,
    region: e.region,
    city: e.city,
    network,
  });
  const HOME = END('DE', 'Example State', 'Lindenau');
  const COAST = END('PT', 'Example Coast', 'Port Alder');
  const FJORD = END('NO', 'Example Fjord', 'Kvalvik');
  const BAY = END('ES', 'Example Bay', 'Santa Mirra');
  const brief = (confidence, count, firstAgo, lastAgo, facts, ends) => ({
    confidence,
    count,
    firstAt: iso(firstAgo),
    lastAt: iso(lastAgo),
    facts,
    caveats: [],
    // As the log keeps them: the country, never the town (the sessions of a confirmed case do have it).
    ends: ends.map((e) => ({
      place: `at:${e.country ?? ''}||`,
      level: 'country',
      country: e.country,
      region: null,
      city: null,
      network: null,
    })),
  });
  const snapshot = (rule, key, person, b, plays) => ({
    rule,
    key,
    person,
    firstAt: b.firstAt,
    lastAt: b.lastAt,
    count: b.count,
    confidence: b.confidence,
    evidence: { plays, facts: b.facts, caveats: b.caveats },
  });
  const add = (ago, kind, who, signal, rule, from, to, by, note, b, detail, snap) =>
    insert.run(
      iso(ago),
      kind,
      who ?? null,
      signal ?? null,
      rule ?? null,
      from ?? null,
      to ?? null,
      by ? 'demo' : null,
      by ?? null,
      note ?? null,
      b ? JSON.stringify(b) : null,
      detail ? JSON.stringify(detail) : null,
      snap ? JSON.stringify(snap) : null,
    );
  const jonas = viewer('Jonas');
  const sam = viewer('Sam');
  const mira = viewer('Mira');
  const odile = viewer('Odile');
  db.transaction(() => {
    // A confirmed case that was reopened after a talk and then marked expected.
    if (jonas) {
      const b = brief(
        'high',
        3,
        74 * DAY,
        74 * DAY,
        { gapMinutes: 38, apartKm: 1840, speedKmh: 2900, maxSpeedKmh: 900 },
        [HOME, FJORD],
      );
      const plays = [
        play(1, 'Kestrel Station', 74 * DAY + 3 * HOUR, 52, HOME, 'Jonas phone', 64496, 'Example Fibre GmbH'),
        play(
          2,
          'Lanternfall',
          74 * DAY + 2 * HOUR - 20 * 60_000,
          40,
          FJORD,
          'Jonas phone',
          64498,
          'Example Mobile NO',
        ),
      ];
      add(74 * DAY, 'raised', jonas, 9001, 'impossibleTravel', null, null, null, null, b);
      add(
        73 * DAY,
        'status',
        jonas,
        9001,
        'impossibleTravel',
        'new',
        'acknowledged',
        'Demo Admin',
        'Asked him about it.',
        b,
      );
      add(
        71 * DAY,
        'status',
        jonas,
        9001,
        'impossibleTravel',
        'acknowledged',
        'confirmed',
        'Demo Admin',
        'He lent the account to a cousin for a week.',
        b,
        { covered: [] },
        snapshot(
          'impossibleTravel',
          'at:DE|Example State|Lindenau>at:NO|Example Fjord|Kvalvik',
          'Jonas',
          b,
          plays,
        ),
      );
      add(
        52 * DAY,
        'status',
        jonas,
        9001,
        'impossibleTravel',
        'confirmed',
        'new',
        'Demo Admin',
        'Reopened: the cousin is family and lives in the household.',
        b,
      );
      add(
        51 * DAY,
        'status',
        jonas,
        9001,
        'impossibleTravel',
        'new',
        'expected',
        'Demo Admin',
        'Family visits. Fine.',
        b,
        { taught: [{ kind: 'place', value: 'at:NO||' }], covered: [] },
      );
    }
    if (sam) {
      // Two streams too many, seen on two evenings and over by itself.
      const b = brief('medium', 2, 40 * DAY, 33 * DAY, { peak: 4, minutes: 76, limit: 3 }, [HOME, HOME]);
      add(40 * DAY, 'raised', sam, 9002, 'concurrentStreams', null, null, null, null, b);
      add(33 * DAY, 'again', sam, 9002, 'concurrentStreams', null, null, null, null, b);
      add(31 * DAY, 'ended', sam, 9002, 'concurrentStreams', null, null, null, null, b);
      // Confirmed this month, with the evidence kept.
      const b2 = brief('high', 2, 13 * DAY, 12 * DAY, { apartKm: 1260, overlapMinutes: 44 }, [HOME, BAY]);
      const plays = [
        play(3, 'The Salt Archive', 13 * DAY + 2 * HOUR, 90, HOME, 'Sam laptop', 64496, 'Example Fibre GmbH'),
        play(
          4,
          'Nosferatu',
          13 * DAY + 2 * HOUR - 30 * 60_000,
          80,
          BAY,
          'Sam tablet',
          64499,
          'Example Cable ES',
        ),
      ];
      add(13 * DAY, 'raised', sam, 9005, 'concurrentPlaces', null, null, null, null, b2);
      add(
        12 * DAY,
        'status',
        sam,
        9005,
        'concurrentPlaces',
        'new',
        'confirmed',
        'Demo Admin',
        'Two households on one account. Told them about the extra seat.',
        b2,
        { covered: [] },
        snapshot(
          'concurrentPlaces',
          'at:DE|Example State|Lindenau>at:ES|Example Bay|Santa Mirra',
          'Sam',
          b2,
          plays,
        ),
      );
    }
    if (mira) {
      const b = brief('medium', 4, 20 * DAY, 18 * DAY, { newDevices: 5, windowDays: 14, threshold: 4 }, [
        HOME,
        HOME,
      ]);
      add(20 * DAY, 'raised', mira, 9003, 'deviceChurn', null, null, null, null, b);
      add(
        18 * DAY,
        'status',
        mira,
        9003,
        'deviceChurn',
        'new',
        'expected',
        'Demo Admin',
        'New phone and two tablets for the move.',
        b,
        { taught: [{ kind: 'device' }], covered: [] },
      );
      const g = brief(
        'low',
        3,
        58 * DAY,
        56 * DAY,
        {
          // A brief keeps no network, name or number: only what the sentence counts.
          reason: 'hosting',
          plays: 3,
          days: 2,
          country: 'PT',
        },
        [COAST, COAST],
      );
      add(58 * DAY, 'raised', mira, 9004, 'geography', null, null, null, null, g);
      add(
        57 * DAY,
        'status',
        mira,
        9004,
        'geography',
        'new',
        'acknowledged',
        'Demo Admin',
        'Probably her VPN. Watching.',
        g,
      );
    }
    // Changes to how detection works.
    add(86 * DAY, 'settings', null, null, 'geography', null, null, 'Demo Admin', null, null, null);
    add(24 * DAY, 'exception', odile ?? null, null, null, null, null, 'Demo Admin', null, null, {
      kind: 'away',
      op: 'add',
      until: iso(-6 * DAY).slice(0, 10),
    });
    add(9 * DAY, 'export', null, null, null, null, null, 'Demo Admin', null, null, {
      format: 'csv',
      rows: 23,
      truncated: false,
    });
    // Notes on signals that are still open.
    for (const [name, text, ago] of [
      ['Odile', 'Hotel TV and the tablet are hers: she is away until Friday.', 20 * HOUR],
      ['Pavel', 'Has not watched since spring. Ask before removing the account.', 6 * DAY],
    ]) {
      const v = viewer(name);
      const s =
        v && db.prepare('SELECT id, rule FROM signals WHERE viewer_id = ? ORDER BY id LIMIT 1').get(v);
      if (s) add(ago, 'note', v, s.id, s.rule, null, null, 'Demo Admin', text, null, null);
    }
  })();
  db.close();
}

/**
 * The minutes of the streams running now, written straight into the database
 * like the plays before them: Wardarr only measures while it runs, and the
 * Now page should show strips with something in them. Each stream has a short
 * invented story (a stall, then a switch to converting; a pause).
 */
function seedLiveSamples(instanceId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const wobble = (i, base, spread) => base + Math.round(Math.sin(i * 1.7) * spread);
  // [minutes so far, what minute i looked like]
  const stories = {
    'session-1': [41, (i) => ({ kbps: wobble(i, 7500, 220), state: 0, method: 0 })],
    // A weak line: the rate drops, then the server converts the video. (Jellyfin cannot report
    // a stall, so no minute here is "buffering".)
    'session-2': [
      23,
      (i) =>
        i < 11
          ? { kbps: wobble(i, 8300, 300), state: 0, method: 0 }
          : i < 13
            ? { kbps: wobble(i, 2200, 400), state: 0, method: 0 }
            : { kbps: wobble(i, 2800, 120), state: 0, method: 3 },
    ],
    'session-3': [6, (i) => ({ kbps: wobble(i, 22000, 400), state: 0, method: 1 })],
    // Audio converted from the start; paused for the last three minutes.
    'session-4': [
      14,
      (i) =>
        i >= 11 ? { kbps: null, state: 1, method: 2 } : { kbps: wobble(i, 6100, 150), state: 0, method: 2 },
    ],
    'session-5': [2, (i) => ({ kbps: wobble(i, 6000, 100), state: 0, method: 0 })],
  };
  const open = db
    .prepare('SELECT id, session_id FROM stream_history WHERE instance_id = ? AND ended_at IS NULL')
    .all(instanceId);
  const now = Math.floor(Date.now() / 60_000);
  const insert = db.prepare(
    `INSERT OR REPLACE INTO stream_samples (play_id, minute, kbps, state, method, position_s)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const started = db.prepare('UPDATE stream_history SET started_at = ?, played_ms = ? WHERE id = ?');
  db.transaction(() => {
    for (const play of open) {
      const story = stories[play.session_id];
      if (!story) continue;
      const [minutes, at] = story;
      // The current minute is the server's own measurement: only the minutes before it are invented.
      for (let i = 0; i < minutes - 1; i++) {
        const m = at(i);
        insert.run(play.id, now - (minutes - 1 - i), m.kbps, m.state, m.method, i * 60);
      }
      started.run(new Date((now - (minutes - 1)) * 60_000).toISOString(), (minutes - 1) * 60_000, play.id);
    }
  })();
  db.close();
}

/**
 * Music and live TV, invented: three listeners with habits of their own (an evening listener, a commuter, a
 * long weekday afternoon at a desk) over ten weeks, and a few channels on the first server (which says it has
 * two tuners) and on the second (which does not say). Artists, albums, tracks and channels are made up; so
 * are the programmes. The plays carry what the recorder writes: a channel for live TV, the item with artist
 * and album for music, per-minute samples for the last two weeks and the hourly peaks for every finished hour.
 * Deterministic, like the rest.
 */
function seedListening(jellyfinId, embyId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  let seed = 31;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const between = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const now = Date.now();
  const DAY = 86_400_000;
  const MIN = 60_000;
  // Local midnight is not needed: the page reads in the viewer's own clock, these are UTC evenings.
  const at = (daysAgo, hour, minute) => {
    const d = new Date(now - daysAgo * DAY);
    d.setUTCHours(hour, minute, 0, 0);
    return d.getTime();
  };

  // ---- music
  const ALBUMS = [
    [
      'Hollow Meridian',
      'Paper Lanterns',
      [
        ['Slow Ember', 231],
        ['Glass Orchard', 204],
        ['Tin Birds', 187],
        ['Low Tide Letter', 259],
      ],
    ],
    [
      'Hollow Meridian',
      'Night Ferry',
      [
        ['Harbour Lights', 214],
        ['Salt Wind', 196],
        ['Last Crossing', 301],
      ],
    ],
    [
      'Velvet Almanac',
      'Thirteen Weather',
      [
        ['Rain Check', 178],
        ['Cold Front', 223],
        ['Clear by Noon', 207],
        ['Lightning Count', 189],
      ],
    ],
    [
      'Juno Fairweather',
      'Small Hours',
      [
        ['Kettle Song', 162],
        ['Radiator', 245],
        ['Hallway Light', 218],
      ],
    ],
    [
      'The Copper Orchard',
      'Late Harvest',
      [
        ['Windfall', 199],
        ['Cider Weather', 236],
        ['Barn Dance', 174],
      ],
    ],
    [
      'Mothlight Quartet',
      'Evenings in Oak',
      [
        ['Moderato for Rain', 412],
        ['Afterglow', 365],
        ['Vesper', 388],
      ],
    ],
    [
      'Osk & Pell',
      'Static Garden',
      [
        ['Seed Bank', 183],
        ['Cut Flowers', 211],
      ],
    ],
  ];
  const TRACKS = [];
  ALBUMS.forEach(([artist, album, list], ai) =>
    list.forEach(([title, seconds]) => TRACKS.push({ artist, album, title, seconds, ai })),
  );
  const addItem = db.prepare(
    `INSERT INTO stream_items (instance_id, item_key, media_type, title, grandparent_title, parent_title)
     VALUES (?, ?, 'track', ?, ?, ?)`,
  );
  const itemOf = new Map();
  const item = (instanceId, t) => {
    const key = `${instanceId}:${t.artist}:${t.album}:${t.title}`;
    if (!itemOf.has(key))
      itemOf.set(
        key,
        Number(
          addItem.run(instanceId, `demo-track-${itemOf.size}`, t.title, t.artist, t.album).lastInsertRowid,
        ),
      );
    return itemOf.get(key);
  };
  // A long tail of records heard once: the explore queue of a listener who likes to try things. Made of
  // invented words, so no artist, album or track is a real one.
  const ADJ = [
    'Amber',
    'Hollow',
    'Quiet',
    'Paper',
    'Salt',
    'Velvet',
    'Copper',
    'Distant',
    'Glass',
    'Slow',
    'Winter',
    'Tin',
    'Low',
    'Northern',
    'Soft',
    'Wild',
    'Pale',
    'Iron',
    'Marble',
    'Linen',
  ];
  const NOUN = [
    'Harbour',
    'Lantern',
    'Orchard',
    'Static',
    'Meridian',
    'Almanac',
    'Ferry',
    'Weather',
    'Cinder',
    'Sparrow',
    'Ledger',
    'Kite',
    'Moth',
    'Tide',
    'Garden',
    'Signal',
    'Compass',
    'Hallway',
    'Kettle',
    'Fable',
  ];
  const LONG_TAIL = [];
  for (let k = 0; k < 36; k++) {
    const artist = `${ADJ[(k * 7 + 3) % 20]} ${NOUN[(k * 11 + 5) % 20]} ${k % 3 === 0 ? 'Society' : k % 3 === 1 ? 'Trio' : 'Club'}`;
    const album = `${NOUN[(k * 3 + 1) % 20]} Songs, ${['I', 'II', 'III', 'IV'][k % 4]}`;
    const seen = new Set();
    for (let n = 0; n < 10; n++) {
      const title = `${ADJ[(k * 5 + n * 3) % 20]} ${NOUN[(k * 7 + n * 9 + 2) % 20]}`;
      if (seen.has(title)) continue;
      seen.add(title);
      LONG_TAIL.push({ artist, album, title, seconds: 150 + ((k * 31 + n * 17) % 130), ai: -1 });
    }
  }
  // Who listens to what, and when. Albums by index: a taste, and one record that arrives late.
  const LISTENERS = [
    {
      user: 'Mira',
      instance: jellyfinId,
      client: 'Jellyfin Web',
      albums: [0, 0, 0, 2, 2, 5, 3],
      newest: [1],
      explore: 0.22,
      queue: 0,
      // Weekday evenings, weekend afternoons.
      plan: (weekend) => (weekend ? [[14, 0.5, 70, 110]] : [[19, 0.6, 45, 95]]),
    },
    {
      user: 'Jonas',
      instance: jellyfinId,
      client: 'Jellyfin Android',
      albums: [4, 4, 6, 3],
      newest: [],
      explore: 0.05,
      queue: 120,
      // The way to work and back.
      plan: (weekend) =>
        weekend
          ? []
          : [
              [7, 0.85, 18, 28],
              [12, 0.5, 4, 9],
              [17, 0.6, 15, 25],
            ],
    },
    {
      user: 'Demo',
      instance: jellyfinId,
      client: 'Jellyfin Media Player',
      albums: [5, 5, 5, 2, 0],
      newest: [],
      // A long weekday at the desk.
      plan: (weekend) => (weekend ? [] : [[10, 0.7, 110, 160]]),
    },
    {
      user: 'Sam',
      instance: embyId,
      client: 'Emby Web',
      albums: [1, 4, 6],
      newest: [],
      plan: (weekend) => (weekend ? [[11, 0.5, 25, 50]] : [[21, 0.3, 20, 40]]),
    },
  ];
  const insert = db.prepare(
    `INSERT INTO stream_history (id, instance_id, session_id, user, title, subtitle, media_type, started_at,
       last_seen_at, ended_at, played_ms, duration_ms, progress, transcoding, resolution, client, item_ref,
       channel, geo_kind)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, 'private')`,
  );
  let id = 300000;
  const HISTORY_DAYS = 78;
  db.transaction(() => {
    for (let back = HISTORY_DAYS; back >= 1; back--) {
      const day = new Date(now - back * DAY);
      const weekend = day.getUTCDay() === 0 || day.getUTCDay() === 6;
      for (const who of LISTENERS) {
        for (const [hour, chance, lo, hi] of who.plan(weekend)) {
          if (rand() > chance) continue;
          // A sitting: tracks one after another, a few seconds apart, until the time is up.
          let t = at(back, hour, between(0, 40));
          let left = between(lo, hi) * MIN;
          // The new record turns up in the last fortnight.
          const pool = who.albums.concat(back <= 16 ? who.newest.concat(who.newest) : []);
          // A favourite is played again and again; the rest of the record gets a turn too.
          while (left > 0) {
            // Now and then something not heard before: the next track of the explore queue.
            let track;
            if (who.explore && rand() < who.explore) {
              track = LONG_TAIL[who.queue++ % LONG_TAIL.length];
            } else {
              const ai = pool[between(0, pool.length - 1)];
              const list = TRACKS.filter((x) => x.ai === ai);
              track = list[between(0, list.length - 1)];
            }
            const skipped = rand() < 0.12;
            const played = (skipped ? between(15, 50) : track.seconds - between(0, 6)) * 1000;
            const start = new Date(t).toISOString();
            const end = new Date(t + played).toISOString();
            id += 1;
            insert.run(
              id,
              who.instance,
              `demo-m-${id}`,
              who.user,
              track.title,
              'track',
              start,
              end,
              end,
              played,
              track.seconds * 1000,
              Math.round((played / (track.seconds * 1000)) * 100),
              who.client,
              item(who.instance, track),
              null,
            );
            t += played + between(2, 9) * 1000;
            left -= played;
          }
        }
      }
    }
  })();

  // ---- live TV
  const PROGRAMMES = {
    'Harbour News 24': ['The Evening Desk', 'Tide Tables', 'Regional Round-up'],
    'Kestrel Sport': ['Matchday Live', 'Night League', 'The Long Table'],
    'Lantern Kids': ['Moth School', 'The Small Lighthouse'],
    'Evening Cinema': ['Feature Presentation', 'Late Feature'],
    'Weather and Tide': ['Forecast', 'Sea State'],
    'Station Nine': ['Open Mic Hour', 'Quiz Night'],
  };
  /** [channel, start (ms), minutes, user, instance, named] */
  const live = [];
  const add = (channel, start, minutes, user, instance, named = true) =>
    live.push({ channel, start, minutes, user, instance, named });
  const fixedDays = new Set([3, 6, 9, 12, 20, 33, 47]);
  for (let back = HISTORY_DAYS; back >= 1; back--) {
    const day = new Date(now - back * DAY);
    const weekend = day.getUTCDay() === 0 || day.getUTCDay() === 6;
    // The evening news: most evenings, one viewer.
    if (rand() < 0.75)
      add('Harbour News 24', at(back, 18, between(0, 20)), between(20, 45), 'Mira', jellyfinId);
    // Sport at the weekend and some weeknights; on busy days, two different channels run at once.
    if (weekend ? rand() < 0.8 : rand() < 0.3)
      add('Kestrel Sport', at(back, weekend ? 15 : 19, between(0, 30)), between(70, 130), 'Demo', jellyfinId);
    if (fixedDays.has(back)) {
      // The news and the sport overlap, and so does a film: every tuner is in use.
      add('Harbour News 24', at(back, 19, 10), 40, 'Mira', jellyfinId);
      add('Kestrel Sport', at(back, 19, 0), 100, 'Demo', jellyfinId);
    }
    // Children's morning at the weekend.
    if (weekend && rand() < 0.7)
      add('Lantern Kids', at(back, 8, between(0, 30)), between(30, 60), 'Jonas', jellyfinId);
    // A film channel some evenings; once with a second viewer on the same channel (one tuner, two streams).
    if (rand() < 0.3)
      add('Evening Cinema', at(back, 21, between(0, 15)), between(60, 110), 'Mira', jellyfinId);
    if (back === 5) add('Evening Cinema', at(back, 21, 5), 80, 'Jonas', jellyfinId);
    if (rand() < 0.2)
      add('Weather and Tide', at(back, 7, between(0, 40)), between(5, 12), 'Jonas', jellyfinId);
    // The second server: now and then, and sometimes a stream with no channel named.
    if (rand() < 0.22)
      add('Station Nine', at(back, 20, between(0, 40)), between(25, 70), 'Sam', embyId, rand() < 0.7);
  }
  live.sort((a, b) => a.start - b.start);
  const minutes = new Map(); // `${instance}:${minute}` -> [{channel|null}]
  const sample = db.prepare(
    'INSERT OR REPLACE INTO stream_samples (play_id, minute, kbps, state, method, position_s) VALUES (?, ?, ?, 0, 0, ?)',
  );
  const twoWeeks = Math.floor((now - 14 * DAY) / MIN);
  db.transaction(() => {
    live.forEach((p, i) => {
      id += 1;
      const programme = PROGRAMMES[p.channel][i % PROGRAMMES[p.channel].length];
      const played = p.minutes * MIN;
      const start = new Date(p.start).toISOString();
      const end = new Date(p.start + played).toISOString();
      // A live stay is named by its channel; the programme is the line under it. An unnamed one has only the programme.
      insert.run(
        ++id,
        p.instance,
        `demo-l-${id}`,
        p.user,
        p.named ? p.channel : programme,
        'live',
        start,
        end,
        end,
        played,
        null,
        0,
        p.instance === jellyfinId ? 'Jellyfin Web' : 'Emby Web',
        null,
        p.named ? p.channel : null,
      );
      if (p.named) db.prepare('UPDATE stream_history SET subtitle = ? WHERE id = ?').run(programme, id);
      const startMinute = Math.floor(p.start / MIN);
      for (let m = 0; m < p.minutes; m++) {
        const key = `${p.instance}:${startMinute + m}`;
        const list = minutes.get(key) ?? [];
        list.push(p.named ? p.channel.toLowerCase() : null);
        minutes.set(key, list);
        if (startMinute + m >= twoWeeks) sample.run(id, startMinute + m, 5200, m * 60);
      }
    });
    // The hourly peaks, as the recorder folds them for every finished hour: the most different channels at once.
    const currentHour = Math.floor(now / 3_600_000);
    const hours = new Map();
    for (const [key, list] of minutes) {
      const [instance, minute] = key.split(':');
      const hour = Math.floor(Number(minute) / 60);
      if (hour >= currentHour) continue;
      const named = new Set(list.filter((c) => c !== null)).size;
      const channels = named + list.filter((c) => c === null).length;
      const h = `${instance}:${hour}`;
      const cur = hours.get(h) ?? { instance, hour, streams: 0, channels: 0, unnamed: 0 };
      cur.streams = Math.max(cur.streams, list.length);
      cur.channels = Math.max(cur.channels, channels);
      cur.unnamed = cur.unnamed || list.includes(null) ? 1 : 0;
      hours.set(h, cur);
    }
    const put = db.prepare(
      'INSERT OR REPLACE INTO stream_live_hourly (instance_id, hour, peak_streams, peak_channels, unnamed) VALUES (?, ?, ?, ?, ?)',
    );
    for (const h of hours.values()) put.run(h.instance, h.hour, h.streams, h.channels, h.unnamed);
  })();
  db.close();
}

/**
 * A backup history like a few months of the default retention level: copies
 * of one real backup with earlier dates in their header and file name.
 */
function seedBackupHistory(dir) {
  const magic = 'WARDARR-BACKUP 1\n';
  const source = readdirSync(dir).find((f) => f.endsWith('.wbak'));
  const raw = readFileSync(path.join(dir, source));
  const end = raw.indexOf(0x0a, magic.length);
  const header = JSON.parse(raw.subarray(magic.length, end).toString('utf8'));
  const payload = raw.subarray(end + 1);
  const H = 3_600_000;
  const D = 24 * H;
  const ages = [
    [2 * H, 'scheduled'],
    [14 * H, 'scheduled'],
    ...[1, 2, 3, 4, 5, 6].map((d) => [d * D + 5 * H, 'scheduled']),
    ...[1, 2, 3, 4, 5, 6, 7].map((w) => [w * 7 * D + 3 * D, 'scheduled']),
    ...[2, 3, 4, 5].map((m) => [m * 30 * D + 9 * D, 'scheduled']),
    [11 * D + 2 * H, 'pre-migration'],
    [40 * D + 7 * H, 'manual'],
  ];
  const now = Date.now();
  ages.forEach(([age, kind], i) => {
    const at = new Date(now - age);
    const stamp = at
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d+Z$/, 'Z');
    const id = `wardarr-${stamp}-${kind}-${(0xd00000 + i).toString(16)}`;
    const line = `${magic}${JSON.stringify({ ...header, createdAt: at.toISOString(), kind })}\n`;
    writeFileSync(path.join(dir, `${id}.wbak`), Buffer.concat([Buffer.from(line), payload]));
  });
}

/**
 * Four months of disk history, written straight into the database like the
 * plays above: Wardarr only samples disks while it runs. The media disk had
 * a big cleanup six weeks ago; the 4K disk fills faster on weekends.
 */
function seedDiskHistory() {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const insert = db.prepare(
    'INSERT INTO disk_samples (disk_key, at, free_bytes, total_bytes) VALUES (?, ?, ?, ?)',
  );
  const now = Date.now();
  const GiB = 1024 ** 3;
  for (const disk of db.prepare('SELECT key, total_bytes, free_bytes FROM disks').all()) {
    const demo = Object.entries(DEMO_DISKS).find(([, d]) => d.totalBytes === disk.total_bytes);
    if (!demo) continue;
    const [name, d] = demo;
    const used = d.totalBytes - d.freeBytes;
    db.prepare('DELETE FROM disk_samples WHERE disk_key = ?').run(disk.key);
    for (let hours = 120 * 24; hours >= 3; hours -= 3) {
      const days = hours / 24;
      const weekday = new Date(now - hours * 3_600_000).getUTCDay();
      const weekend = weekday === 0 || weekday === 6;
      let u = used - d.perDay * days;
      if (name === 'data' && days > 42) u += 700 * GiB;
      // Upgrades land in bursts on weekends.
      if (name === 'uhd') u += (weekend ? 1.6 : -0.4) * d.perDay * rand();
      u += (rand() - 0.5) * d.perDay * 0.5;
      if (name === 'system') u = used + (rand() - 0.5) * 2 * GiB;
      const at = new Date(now - hours * 3_600_000).toISOString();
      const free = Math.max(0, Math.min(d.totalBytes, d.totalBytes - Math.round(u)));
      insert.run(disk.key, at, free, d.totalBytes);
    }
  }
  db.close();
}

/**
 * Tdarr: a month of daily counters, so the history and the space saved trend
 * have something to show, and a node that was connected until a few hours
 * ago, so the stack map and the issue center show an offline node.
 * Written straight into the database, like the stream history.
 */
function seedTranscodeHistory(instanceId) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const today = db
    .prepare('SELECT * FROM transcode_daily WHERE instance_id = ? ORDER BY day DESC LIMIT 1')
    .get(instanceId);
  if (!today) throw new Error('Tdarr was not polled');
  const insert = db.prepare(
    `INSERT INTO transcode_daily (instance_id, day, transcodes, health_checks, saved_bytes,
       failed_transcodes, failed_health_checks, queued) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const row = { ...today };
  for (let i = 1; i < 30; i++) {
    // Walk back one day: undo that day's work.
    const weekend = new Date(Date.now() - (i - 1) * 86_400_000).getUTCDay() % 6 === 0;
    const transcodes = Math.round((weekend ? 30 : 14) + rand() * 12);
    row.transcodes -= transcodes;
    row.health_checks -= Math.round(transcodes * 1.4 + rand() * 6);
    row.saved_bytes -= Math.round(transcodes * (0.7 + rand() * 0.9) * 1024 ** 3);
    if (i === 1 || i === 3 || i === 9 || i === 16) row.failed_transcodes -= 1;
    if (i === 2) row.failed_health_checks -= 1;
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    insert.run(
      instanceId,
      day,
      row.transcodes,
      row.health_checks,
      row.saved_bytes,
      Math.max(0, row.failed_transcodes),
      Math.max(0, row.failed_health_checks),
      row.queued + Math.round(rand() * 40),
    );
  }
  const seen = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const first = new Date(Date.now() - 40 * 86_400_000).toISOString();
  db.prepare(
    'INSERT INTO transcode_nodes (instance_id, node_id, name, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
  ).run(instanceId, 'node-garage', 'Garage NAS', first, seen);
  db.close();
}

/**
 * Pause while streaming: the evenings of the last two weeks on which Wardarr
 * held SABnzbd and Tdarr back, after the pause that runs now. Written straight
 * into the database, like the plays: Wardarr only records them while it runs.
 */
function seedStreamPauseHistory(targets) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  const row = db.prepare('SELECT state FROM playback_pause WHERE id = 1').get();
  if (!row) throw new Error('pause while streaming is not set up');
  const state = JSON.parse(row.state);
  const D = 86_400_000;
  const M = 60_000;
  const now = Date.now();
  const past = [
    [1, 20 * 60 + 5, 112, 2, [targets.sab, targets.tdarr], 'playback'],
    [2, 21 * 60 + 40, 48, 1, [targets.sab], 'playback'],
    [3, 19 * 60 + 15, 141, 3, [targets.sab, targets.tdarr], 'playback'],
    [5, 20 * 60 + 30, 26, 1, [targets.sab], 'hand'],
    [6, 14 * 60 + 10, 95, 2, [targets.sab, targets.tdarr], 'playback'],
    [9, 21 * 60, 52, 1, [targets.sab], 'playback'],
    [12, 20 * 60 + 45, 128, 2, [targets.sab, targets.tdarr], 'playback'],
  ].map(([daysAgo, minuteOfDay, minutes, peak, list, endedBy]) => {
    const day = new Date(now - daysAgo * D);
    day.setUTCHours(0, 0, 0, 0);
    const start = day.getTime() + minuteOfDay * M;
    return {
      start: new Date(start).toISOString(),
      end: new Date(start + minutes * M).toISOString(),
      targets: list,
      peak,
      endedBy,
    };
  });
  state.episodes = [...(state.episodes ?? []).filter((e) => e.end === null), ...past];
  db.prepare('UPDATE playback_pause SET state = ? WHERE id = 1').run(JSON.stringify(state));
  db.close();
}

const dataDir = mkdtempSync(path.join(tmpdir(), 'wardarr-demo-'));
try {
  start([path.join(here, 'services.mjs')], { DEMO_MOCK_PORT: String(MOCK_PORT) });
  start([path.join(root, 'apps/server/dist/main.js')], {
    WARDARR_DATA_DIR: dataDir,
    WARDARR_PORT: String(PORT),
    WARDARR_HOST: '127.0.0.1',
    WARDARR_LOG_LEVEL: 'warn',
    // The invented guide data, never the real TRaSH Guides.
    WARDARR_TRASH_DIR: path.join(root, 'testbed/trash-guides'),
  });
  await waitFor(`${MOCK}/__ready`);
  await waitFor(`${BASE}/healthz`);

  // ------------------------------------------------------------ set up
  csrf = (await must('POST', '/api/setup/admin', ADMIN)).csrfToken;
  const me = await must('GET', '/api/auth/me');
  await must('PATCH', `/api/users/${me.user.id}`, { displayName: 'Demo Admin' });
  const userIds = {};
  for (const u of USERS) {
    const { seerrId: _s, ...body } = u;
    const created = await must('POST', '/api/users', body);
    userIds[u.username] = created.id ?? created.user?.id;
  }
  const ids = {};
  for (const [adapter, name, mockPath, fields] of INSTANCES) {
    const created = await must('POST', '/api/instances', {
      adapter,
      name,
      baseUrl: `${MOCK}/${mockPath}`,
      fields,
    });
    ids[mockPath] = created.id;
  }
  for (const id of Object.values(ids)) await must('POST', `/api/instances/${id}/poll`);

  // Link Wardarr users to Seerr users, so requests show who asked.
  await call('PUT', `/api/requests/links/${me.user.id}`, { externalId: 1 });
  for (const u of USERS)
    await call('PUT', `/api/requests/links/${userIds[u.username]}`, { externalId: u.seerrId });

  // Notification channels.
  const events = { issueOpened: 'warning', issueResolved: true, requestPending: true };
  await call('POST', '/api/notifications', {
    name: 'Phone',
    kind: 'ntfy',
    language: 'en',
    events,
    config: { server: `${MOCK}/ntfy`, topic: 'wardarr-demo' },
  });
  await call('POST', '/api/notifications', {
    name: 'Home automation',
    kind: 'webhook',
    language: 'en',
    events: { ...events, issueOpened: 'critical', requestPending: false },
    config: { url: `${MOCK}/hook/wardarr` },
  });

  // TRaSH Guides: three templates, two synced instances, one with a change
  // made by hand, one waiting for its first sync.
  const trashTemplate = async (name, product, profiles, extra = {}) => {
    const catalog = await must('GET', `/api/trash/catalog/${product}`);
    const config = {
      profiles: profiles.map((n) => catalog.profiles.find((p) => p.name === n).suggested),
      qualitySize: catalog.qualitySizes[0]?.trashId ?? null,
      naming: Object.fromEntries(Object.keys(catalog.naming).map((k) => [k, 'default'])),
      rename: true,
      ...extra,
    };
    return (await must('POST', '/api/trash/templates', { name, product, config })).template.id;
  };
  const trashTemplates = {
    radarr: await trashTemplate('Movies HD', 'radarr', ['Example HD Bluray + WEB']),
    'radarr-4k': await trashTemplate('Movies 4K', 'radarr', ['Example UHD Bluray + WEB']),
    sonarr: await trashTemplate('Series', 'sonarr', ['Example WEB-1080p', '[German] Example WEB-1080p']),
  };
  for (const [key, templateId] of Object.entries(trashTemplates)) {
    await must('PUT', `/api/trash/instances/${ids[key]}/template`, { templateId });
  }
  for (const key of ['radarr', 'radarr-4k'])
    await must('POST', `/api/trash/instances/${ids[key]}/sync`, { confirm: true });
  await must('PUT', `/api/trash/instances/${ids.radarr}/guard`, { mode: 'auto', confirm: true });
  await fetch(`${MOCK}/__drift/radarr-4k`, { method: 'POST' });
  for (const key of Object.keys(trashTemplates)) await must('POST', `/api/trash/instances/${ids[key]}/check`);

  seedStreamHistory(ids.jellyfin);
  seedAnnexHistory(ids['jellyfin-annex']);
  seedPeople(ids.jellyfin, ids.emby);
  seedDevices(ids.jellyfin);
  seedPlaces(ids.jellyfin, ids.emby);
  seedListening(ids.jellyfin, ids.emby);
  await seedApiKeys();
  seedSignals(ids.jellyfin);
  await must('POST', '/api/backups', {});
  seedBackupHistory(path.join(dataDir, 'backups'));
  await must('POST', '/api/storage/refresh');
  seedDiskHistory();
  await must('POST', '/api/storage/refresh');
  seedTranscodeHistory(ids.tdarr);
  await must('POST', `/api/library/${ids.jellyfin}/refresh`);
  await must('POST', `/api/library/${ids['jellyfin-annex']}/refresh`);
  await must('POST', `/api/library/${ids.emby}/refresh`);

  // Read 30 days of invented indexer statistics and grab history.
  await must('POST', '/api/indexer-insights/collect');
  seedIndexerStatus(ids.prowlarr);

  // The gatekeeper on in both download clients and the full-HD *arr apps,
  // then one read of what they blocked.
  await must('PUT', '/api/gatekeeper/settings', {
    targets: Object.fromEntries(['sabnzbd', 'qbittorrent', 'sonarr', 'radarr'].map((k) => [ids[k], true])),
  });
  await must('POST', '/api/gatekeeper/collect');
  await must('POST', '/api/indexer-insights/collect');
  // Pause while streaming: SABnzbd slowed down while anyone watches, Tdarr
  // paused only for streams Jellyfin converts (the one that does is paused).
  const rule = (over) => ({
    enabled: true,
    streams: 'any',
    place: 'anywhere',
    minStreams: 1,
    action: 'pause',
    limitBytes: 5 * 1024 * 1024,
    nodes: [],
    ...over,
  });
  await must('PUT', '/api/stream-pause/settings', {
    enabled: true,
    ignoredServers: [],
    countPaused: false,
    resumeDelayMinutes: 5,
    targets: {
      [ids.sabnzbd]: rule({ action: 'limit', limitBytes: 8 * 1024 * 1024 }),
      [ids.tdarr]: rule({ streams: 'converted' }),
    },
  });
  // The upload the headroom is measured against: a home line with a modest upload.
  await must('PUT', '/api/delivery/settings', { uplinkKbps: 18000, servers: {} });
  seedStreamPauseHistory({
    sab: { id: ids.sabnzbd, name: 'SABnzbd', adapter: 'sabnzbd' },
    tdarr: { id: ids.tdarr, name: 'Tdarr', adapter: 'tdarr' },
  });
  // The priority watchdog in preview, with one run in its log; after the
  // blocked downloads are read, so the run and the plan agree.
  await must('PUT', '/api/indexer-insights/priorities', {
    enabled: true,
    mode: 'preview',
    includeApps: true,
  });
  await must('POST', '/api/indexer-insights/priorities/run');

  // Quality scores: hand-made custom formats next to the TRaSH ones, then
  // read every file once and wait until all reads are done.
  await fetch(`${MOCK}/__quality`, { method: 'POST' });
  await must('POST', '/api/quality/refresh', {});
  for (let i = 0; i < 60; i++) {
    const q = await must('GET', '/api/quality');
    if (!q.instances.some((x) => x.refreshing)) break;
    await sleep(500);
  }

  // Give the jobs (issue engine, library) a moment, then poll again.
  await sleep(3000);
  for (const id of Object.values(ids)) await call('POST', `/api/instances/${id}/poll`);
  for (const id of ['sonarr', 'radarr', 'radarr-4k', 'lidarr']) {
    await call('POST', `/api/cleaner/${ids[id]}/run`);
    await call('POST', `/api/hunting/${ids[id]}/run`);
  }
  // Instant updates for Jellyfin, with one call from it, so it shows as instant.
  const hook = await must('POST', `/api/instances/${ids.jellyfin}/webhook`);
  await fetch(`${BASE}${hook.path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"Event":"PlaybackStart"}',
  });
  await sleep(3000);

  // Watching → Now: minutes behind the streams that run, then two admin actions
  // (a message, and ending a short extra stream), so the log has entries and
  // the mock server's control endpoints are used the way Wardarr uses them.
  seedLiveSamples(ids.jellyfin);
  // The dialog sends back what it showed; the server acts only if the stream still is that.
  const shown = (await must('GET', '/api/streams/live')).sessions;
  const expecting = (id) => {
    const s = shown.find((x) => x.id === id);
    return {
      expectedTitle: s.title,
      expectedUser: s.user,
      expectedSubtitle: s.subtitle ?? null,
      expectedStartedAt: s.startedAt,
    };
  };
  await must('POST', `/api/streams/sessions/${ids.jellyfin}/session-2/message`, {
    text: 'Your connection is slow right now. Lowering the quality in the app should stop the stalls.',
    confirm: true,
    ...expecting('session-2'),
  });
  await must('POST', `/api/streams/sessions/${ids.jellyfin}/session-5/end`, {
    reason: 'This server restarts for an update in five minutes.',
    confirm: true,
    ...expecting('session-5'),
  });
  const calls = await (await fetch(`${MOCK}/jellyfin/__calls`)).json();
  if (calls.length !== 3) throw new Error(`expected 3 control calls, saw ${JSON.stringify(calls)}`);
  await call('POST', `/api/instances/${ids.jellyfin}/poll`);
  await sleep(2000);

  // ----------------------------------------------------------- capture
  const fixtures = {};
  const get = async (p) => {
    const r = await call('GET', p);
    fixtures[p] = { status: r.status, body: r.data };
    if (r.status >= 400) console.warn(`  ${p} -> ${r.status}`);
    return r.data;
  };

  for (const p of [
    '/api/setup/status',
    '/api/auth/me',
    '/api/capabilities',
    '/api/overview',
    '/api/adapters',
    '/api/instances',
    '/api/queue',
    '/api/users',
    '/api/notifications',
    '/api/backups',
    '/api/indexers',
    '/api/quality',
    '/api/topology',
    '/api/tdarr',
    '/api/stream-pause',
    '/api/privacy',
    '/api/api-keys',
    '/api/v1/openapi.json',
    '/api/streams/history?limit=25',
    '/api/streams/live',
    '/api/discover/instances',
    '/api/discover/options',
    '/api/requests/links',
  ])
    await get(p);

  // Every scored file once; the demo cuts states and pages out of it.
  const qualityFiles = [];
  for (let offset = 0; ; offset += 100) {
    const r = await call('GET', `/api/quality/files?offset=${offset}&limit=100`);
    qualityFiles.push(...(r.data?.files ?? []));
    if (!r.data?.files?.length || qualityFiles.length >= r.data.total) break;
  }
  fixtures['/api/quality/files'] = { status: 200, body: { total: qualityFiles.length, files: qualityFiles } };

  for (const id of Object.values(ids)) {
    await get(`/api/instances/${id}`);
    await get(`/api/instances/${id}/settings`);
  }

  const issues = await get('/api/issues?status=all');
  for (const i of issues ?? []) await get(`/api/issues/${encodeURIComponent(i.fingerprint)}`);

  const cleaner = await get('/api/cleaner');
  for (const inst of cleaner?.instances ?? []) {
    const id = encodeURIComponent(inst.instanceId);
    await get(`/api/cleaner/${id}/preview`);
    await get(`/api/cleaner/history?instance=${id}&limit=100`);
    await get(`/api/cleaner/activity?instance=${id}&days=14`);
  }

  const hunting = await get('/api/hunting');
  for (const inst of hunting?.instances ?? [])
    await get(`/api/hunting/${encodeURIComponent(inst.instanceId)}/filters`);

  for (const list of ['trending', 'movies', 'tv']) await get(`/api/discover?list=${list}&page=1`);
  for (const f of FILMS) await get(`/api/discover/movie/${f.tmdbId}`);
  for (const s of SERIES) await get(`/api/discover/tv/${s.tmdbId}`);

  for (const status of ['all', 'pending', 'approved', 'processing', 'available', 'failed', 'declined']) {
    await get(`/api/requests?status=${status}&take=20&skip=0`);
    await get(`/api/requests/mine?status=${status}&take=20&skip=0`);
  }

  const trash = await get('/api/trash');
  await get('/api/trash/history?limit=100');
  for (const product of ['radarr', 'sonarr']) await get(`/api/trash/catalog/${product}`);
  for (const inst of trash?.instances ?? [])
    if (inst.templateId) await get(`/api/trash/instances/${encodeURIComponent(inst.id)}/preview`);

  for (const range of ['24h', '7d', '30d', '90d']) await get(`/api/indexer-insights?range=${range}`);
  await get('/api/indexer-insights/priorities');
  for (const days of [30, 90, 365]) await get(`/api/storage?days=${days}`);
  for (const range of ['7d', '30d', '90d']) await get(`/api/gatekeeper?range=${range}`);

  // History import: after every play was seeded, before the numbers that include the imported plays are recorded.
  await seedImports(ids, get);

  for (const days of [7, 30, 90, 365]) {
    await get(`/api/library?days=${days}`);
    await get(`/api/stats?days=${days}`);
    await get(`/api/streams/converted?days=${days}`);
    await get(`/api/delivery?days=${days}`);
    await get(`/api/delivery/moved?days=${days}`);
  }
  // Music and live TV: every range, and the tuners of each server (the second one does not say how many it has).
  for (const days of [7, 30, 90, 365]) {
    await get(`/api/streams/music?days=${days}`);
    await get(`/api/streams/live-tv?days=${days}`);
    for (const id of [ids.jellyfin, ids.emby]) await get(`/api/streams/live-tv?days=${days}&server=${id}`);
  }
  await get('/api/delivery/settings');
  for (const id of [ids.jellyfin, ids.emby]) await get(`/api/delivery?days=30&server=${id}`);

  // Origins: the report of each range, and the latest plays of the biggest places of each (the page asks for 12).
  for (const days of [7, 30, 90, 365]) {
    const origins = await get(`/api/streams/origins?days=${days}`);
    // The places were written straight into the history, as a location database would have left them; the demo server
    // has no database file, so the recording says it has one (it is the recording of an invented one).
    if (origins) origins.geo = { city: true, asn: true, dbip: true };
    for (const place of (origins?.places ?? []).slice(0, 12))
      await get(`/api/streams/origins/plays?days=${days}&place=${encodeURIComponent(place.key)}&limit=12`);
  }

  // The catalog: counted by the library refreshes above, rolled up in the
  // background. Wait for both, then record each list once: the demo cuts
  // filters and pages out of these recordings.
  for (let i = 0; i < 120; i++) {
    const c = await must('GET', '/api/catalog');
    if (!c.building && c.servers.length >= 2 && c.servers.every((x) => x.countState === 'ok') && c.at) break;
    await sleep(500);
  }
  await sleep(2500);
  await get('/api/catalog');
  const everything = async (route) => {
    const rows = [];
    let total;
    for (let offset = 0; ; offset += 100) {
      const r = await call('GET', `/api/catalog/${route}?limit=100&offset=${offset}`);
      const list = r.data?.titles ?? r.data?.groups ?? [];
      total = r.data?.total ?? 0;
      rows.push(...list);
      if (!list.length || rows.length >= total) break;
    }
    return { total, rows };
  };
  const all = await everything('titles');
  fixtures['/api/catalog/titles'] = { status: 200, body: { total: all.total, titles: all.rows } };
  const dups = await everything('duplicates');
  fixtures['/api/catalog/duplicates'] = { status: 200, body: { total: dups.total, groups: dups.rows } };
  const quit = await everything('unfinished');
  fixtures['/api/catalog/unfinished'] = { status: 200, body: { total: quit.total, titles: quit.rows } };
  for (const days of [90, 180, 365]) {
    await get(`/api/catalog/stale?days=${days}&limit=100`);
    fixtures[`/api/catalog/stale?days=${days}`] = fixtures[`/api/catalog/stale?days=${days}&limit=100`];
    delete fixtures[`/api/catalog/stale?days=${days}&limit=100`];
    for (const id of [ids.jellyfin, ids['jellyfin-annex']]) {
      await get(`/api/catalog/stale?days=${days}&limit=100&server=${id}`);
      fixtures[`/api/catalog/stale?days=${days}&server=${id}`] =
        fixtures[`/api/catalog/stale?days=${days}&limit=100&server=${id}`];
      delete fixtures[`/api/catalog/stale?days=${days}&limit=100&server=${id}`];
    }
    // What clearing the sure titles buys on the disks they are on (Storage's forecast, and the folders of the libraries).
    await get(`/api/catalog/runway?days=${days}`);
    for (const id of [ids.jellyfin, ids['jellyfin-annex']])
      await get(`/api/catalog/runway?days=${days}&server=${id}`);
  }

  // People: Jonas has two accounts and one person is merged on purpose, so the page shows a
  // merged person and a change that can be undone. The other matches stay open.
  {
    const list = (await call('GET', '/api/people?days=30')).data.people;
    const onJellyfin = list.find((p) => p.accounts.some((a) => a.account === 'Jonas'));
    const onEmby = list.find((p) => p.accounts.some((a) => a.account === 'jonas'));
    // Each account has its own history of standing before they are merged; the merged person takes the lower one.
    for (const [person, points, note, ago] of [
      [onJellyfin.id, -10, 'Streamed from a friend’s flat for a week; they agreed to stop.', 14],
      [onEmby.id, -20, 'The account was used by two people at the same time.', 6],
    ]) {
      const made = await must('POST', `/api/standing/${person}/adjust`, { points, note });
      backdateStanding(made.line.id, ago, ago);
    }
    await must('POST', '/api/people/merge', { into: onJellyfin.id, from: onEmby.id });
    for (const days of [7, 30, 90, 365]) {
      const view = await get(`/api/people?days=${days}`);
      for (const p of view.people) await get(`/api/people/${p.id}?days=${days}`);
    }
    await get('/api/people/suggestions');
    await get('/api/people/changes');
    await get('/api/people/marks');
  }

  // Devices: every range and filter the page offers, and every device's own page.
  for (const days of [7, 30, 90, 365]) {
    for (const filter of ['all', 'converted', 'new', 'shared']) {
      const view = await get(`/api/devices?days=${days}&filter=${filter}`);
      if (filter !== 'all') continue;
      for (const d of view?.rows ?? []) await get(`/api/devices/${d.id}?days=${days}`);
    }
  }

  // The calendar asks for ranges around the visitor's today. The demo cuts
  // them out of one recording that spans the six weeks of the month view and a little more.
  const calendarQuery = new URLSearchParams({
    start: new Date(Date.now() - 15 * 86_400_000).toISOString(),
    end: new Date(Date.now() + 37 * 86_400_000).toISOString(),
  });
  await get(`/api/calendar?${calendarQuery}`);
  fixtures['/api/calendar'] = fixtures[`/api/calendar?${calendarQuery}`];
  delete fixtures[`/api/calendar?${calendarQuery}`];
  // An iCal link that a calendar app has already fetched. Its token is never recorded.
  const feed = await must('POST', '/api/calendar/feed');
  await fetch(`${BASE}${feed.path}`);
  await get('/api/calendar/feed');
  await get('/api/calendar/feeds');

  // The live trend and the issue timeline only have today's data on a fresh
  // server. The demo shows an invented hour and fortnight around those values.
  const overview = fixtures['/api/overview'].body;
  // How fast new streams showed up, likewise: an invented evening, two found
  // by asking before the webhook was set up, the rest announced by Jellyfin.
  const jellyfin = overview.instances.find((i) => i.id === ids.jellyfin);
  if (jellyfin?.detection) {
    const delays = [8400, 13100, 900, 1200, 700, 1100, 800, 1500, 1000];
    jellyfin.detection.recent = delays.map((ms, i) => ({ ms, viaHook: i > 1 }));
  }
  const trend = await get('/api/overview/trend');
  const wave = (i, base, spread) =>
    Math.max(0, Math.round(base + spread * Math.sin(i / 5) + spread * 0.4 * Math.sin(i / 1.7)));
  const nowMinute = Math.floor(Date.now() / 60_000) * 60_000;
  trend.points = Array.from({ length: 60 }, (_, i) => ({
    at: new Date(nowMinute - (59 - i) * 60_000).toISOString(),
    speed: i === 59 ? overview.stats.downloadSpeed : wave(i, overview.stats.downloadSpeed * 0.8, 18e6),
    downloads: i === 59 ? overview.stats.activeDownloads : Math.max(1, wave(i, 3, 1.5)),
    streams: i === 59 ? overview.stats.activeStreams : Math.min(4, wave(i + 20, 2, 1.4)),
  }));
  const timeline = await get('/api/issues/timeline?days=14');
  const past = [0, 1, 0, 2, 1, 0, 0, 3, 1, 0, 2, 1, 0];
  timeline.days = timeline.days.map((d, i) =>
    i < past.length ? { ...d, warning: past[i], info: i % 4 === 1 ? 1 : 0, critical: i === 7 ? 1 : 0 } : d,
  );

  // The same for the cleaner's fortnight: a few strikes, removals and imports,
  // each one an entry in the history, so the chart and the list agree.
  for (const [n, inst] of (cleaner?.instances ?? []).entries()) {
    const q = encodeURIComponent(inst.instanceId);
    inventCleanerDays(
      inst,
      n,
      fixtures[`/api/cleaner/activity?instance=${q}&days=14`]?.body,
      fixtures[`/api/cleaner/history?instance=${q}&limit=100`]?.body,
    );
  }

  // Hunting only has today's searches; invent a month of them, and count the
  // stats from that same list, the way the server does, so the two agree.
  for (const [n, inst] of (fixtures['/api/hunting']?.body?.instances ?? []).entries()) {
    if (inst.pause) continue;
    inventSearches(inst, n, Date.now());
  }

  // The demo server downloads no location database. Show the free DB-IP files
  // as Wardarr keeps them: downloaded by itself at the start of this month.
  const privacy = fixtures['/api/privacy'].body;
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 6));
  const age = Math.floor((now.getTime() - monthStart.getTime()) / 86_400_000);
  privacy.geo.databases = [
    { kind: 'city', size: 131_872_340, type: 'DBIP-City-Lite' },
    { kind: 'asn', size: 8_317_552, type: 'DBIP-ASN-Lite (compat=GeoLite2-ASN)' },
  ].map(({ kind, size, type }) => ({
    kind,
    source: 'download',
    type,
    builtAt: monthStart.toISOString(),
    ageDays: age,
    stale: false,
    sizeBytes: size,
    error: null,
  }));
  privacy.geo.download = {
    enabled: true,
    setting: true,
    forcedOff: false,
    running: false,
    checkedAt: new Date(now.getTime() - 3 * 3_600_000).toISOString(),
    error: null,
  };

  // The keys were all made a moment ago; the demo shows keys with some history, and ids that do not change.
  const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const story = {
    'Weekly report': { made: 9, used: null, revoked: null },
    'Home dashboard': { made: 41, used: 0.08, revoked: null },
    'Old script': { made: 130, used: 70, revoked: 12 },
  };
  const keyBody = fixtures['/api/api-keys'].body;
  keyBody.keys = keyBody.keys
    .map((k) => {
      const h = story[k.name];
      return {
        ...k,
        createdAt: ago(h.made),
        lastUsedAt: h.used === null ? null : ago(h.used),
        revokedAt: h.revoked === null ? null : ago(h.revoked),
        expiresAt: k.expiresAt ? new Date(Date.parse(ago(h.made)) + 30 * 86_400_000).toISOString() : null,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((k, i) => ({ ...k, id: `${'abcdef'[i]}1b2c3d4e5f6`, prefix: `wdr_${'abcdef'[i]}1b2c3d4e5f6` }));

  // Answers to a few actions, so buttons in the demo show real results.
  const mutations = {};
  const radarr4k = encodeURIComponent(ids['radarr-4k']);
  const blocked = cleaner?.instances
    .find((i) => i.instanceId === ids['radarr-4k'])
    ?.downloads.find((d) => JSON.stringify(d).includes('DEMOIMPORT01'));
  const preview = await call('POST', `/api/cleaner/${radarr4k}/downloads/import-preview`, {
    key: blocked?.key,
  });
  mutations[`POST /api/cleaner/${radarr4k}/downloads/import-preview`] = {
    status: preview.status,
    body: preview.data,
  };
  const test = await call('POST', '/api/instances/test', {
    adapter: 'sonarr',
    baseUrl: `${MOCK}/sonarr`,
    fields: { apiKey: DEMO_KEY },
  });
  mutations['POST /api/instances/test'] = { status: test.status, body: test.data };
  const record = async (method, p, body) => {
    const r = await call(method, p, body);
    mutations[`${method} ${p}`] = { status: r.status, body: r.data };
  };
  const templates = trash?.templates ?? [];
  const movies = templates.find((x) => x.name === 'Movies HD');
  if (movies) await record('POST', '/api/trash/resolve', { product: 'radarr', config: movies.config });
  for (const key of ['radarr', 'radarr-4k', 'sonarr', 'sonarr-4k']) {
    const id = encodeURIComponent(ids[key]);
    await record('POST', `/api/trash/instances/${id}/suggest`);
  }
  await record('POST', `/api/trash/instances/${encodeURIComponent(ids.radarr)}/release-test`, {
    title: 'Sunrise.A.Song.of.Two.Humans.1927.1080p.BluRay.x264-EXAMPLE',
  });

  // Signals: the two detections that are off by default are turned on and a pass runs. Mira's second place is
  // marked as expected (teaching it), so the Expected list has something in it. The list is recorded whole
  // (the demo cuts each view out of it) with each detection's test at its own settings.
  {
    await must('PUT', '/api/signals/rules/geography', {
      settings: { enabled: true, flagHosting: true, deny: [], allow: [] },
    });
    await must('PUT', '/api/signals/rules/dormancy', { settings: { enabled: true, days: 120 } });
    await must('POST', '/api/signals/run', { full: true });
    const open = await must('GET', '/api/signals?view=open');
    const mira = open.signals.find((s) => s.person.name === 'Mira' && s.rule === 'concurrentPlaces');
    const saltmarsh = mira?.offers.find((o) => o.kind === 'place' && String(o.value).includes('Saltmarsh'));
    if (mira && saltmarsh)
      await must('POST', `/api/signals/${mira.id}/status`, {
        status: 'expected',
        note: 'Visits family there.',
        teach: [saltmarsh],
      });
    // Standing: a few decisions, dated back so the page has a history to show. Tobi's hosting network was confirmed
    // three weeks ago, and Mira has two adjustments by hand, one since taken back. Odile's signals stay open, so the
    // drawer shows what confirming one would do.
    {
      const found = (await must('GET', '/api/signals?view=all&limit=200')).signals;
      const people = (await must('GET', '/api/people?days=30')).people;
      const idOf = (name) => people.find((p) => p.name === name)?.id;
      const confirm = async (name, rule, ago, happened, note) => {
        const s = found.find((x) => x.person.name === name && x.rule === rule && x.status === 'new');
        if (!s) return;
        await must('POST', `/api/signals/${s.id}/status`, { status: 'confirmed', note });
        const line = (await must('GET', `/api/standing/${s.person.id}`)).lines.find((l) => l.signal === s.id);
        backdateStanding(line.id, ago, happened);
      };
      await confirm('Tobi', 'geography', 21, 23, 'A hosting network on three evenings.');
      const mira = idOf('Mira');
      if (mira) {
        const first = await must('POST', `/api/standing/${mira}/adjust`, {
          points: -8,
          note: 'Shared the login with a flatmate.',
        });
        backdateStanding(first.line.id, 75, 75);
        await must('POST', `/api/standing/lines/${first.line.id}/withdraw`, {
          note: 'The flatmate has an account of their own now.',
        });
        backdateStanding(first.line.id, 75, 75, 12);
        const second = await must('POST', `/api/standing/${mira}/adjust`, {
          points: -25,
          note: 'The password was posted in a public thread. It has been changed since.',
        });
        backdateStanding(second.line.id, 9, 9);
      }
    }
    const all = await get('/api/signals?view=all&limit=200');
    const rules = await get('/api/signals/rules');
    // What was taught is recorded whole too; the demo cuts one person's out of it.
    await get('/api/signals/exceptions');
    await get('/api/people?days=365');
    // The demo server has no location database file, so the recording says it has one, as it does for Origins.
    all.available = { places: true, networks: true };
    for (const r of [...all.rules, ...rules.rules]) r.missing = [];
    for (const r of rules.rules)
      await record('POST', `/api/signals/rules/${r.id}/preview`, { settings: r.settings, days: 90 });
    // Standing, as it stands now: the list, the settings, and every person's own history (a page is opened for anyone).
    await get('/api/standing');
    await get('/api/standing/settings');
    for (const p of (await must('GET', '/api/people?days=30')).people) await get(`/api/standing/${p.id}`);
  }

  // Automations: four invented rules written the way the page writes them, a month of invented firings and
  // each trigger's test on the recorded history. The one that can reach a player is tried first, as the
  // page makes the admin do. Nothing here ran for real: the log is written straight into the database.
  {
    // The invented install is a few months old: a rule that reaches a player is tried over a month of history.
    backdateInstall(120);
    const people = (await call('GET', '/api/people?days=30')).data.people;
    const person = (name) => people.find((p) => p.name === name);
    const fresh = async (name, definition, limits) =>
      (await must('POST', '/api/automations', { name, definition, limits })).id;
    const farApart = await fresh(
      'Far apart',
      {
        trigger: 'signalRaised',
        conditions: { signals: ['concurrentPlaces', 'impossibleTravel'], minConfidence: 'medium' },
        actions: [{ kind: 'notify', channels: [] }],
      },
      { cooldownMin: 60, maxPerDay: 10 },
    );
    const thirdDefinition = {
      trigger: 'streamStarted',
      conditions: { minPersonStreams: 3 },
      actions: [{ kind: 'message', text: 'You are watching on three devices at once. Please close one.' }],
    };
    const third = await fresh('A third stream', thirdDefinition, { cooldownMin: 30, maxPerDay: 5 });
    const afterConfirm = await fresh(
      'End it once I confirm',
      {
        trigger: 'signalConfirmed',
        conditions: { signals: ['concurrentStreams'], minConfidence: 'low' },
        actions: [
          { kind: 'notify', channels: [] },
          { kind: 'end', reason: 'This account looks shared. Please ask the person who runs the server.' },
        ],
      },
      { cooldownMin: 120, maxPerDay: 3 },
    );
    const night = await fresh(
      'Converted at night',
      {
        trigger: 'streamStarted',
        conditions: { delivery: 'converted', hours: { from: 22, to: 6 }, tz: 0 },
        actions: [{ kind: 'notify', channels: [] }],
      },
      { cooldownMin: 240, maxPerDay: 4 },
    );
    const tried = await must('POST', '/api/automations/preview', {
      definition: thirdDefinition,
      limits: { cooldownMin: 30, maxPerDay: 5 },
      days: 30,
      ruleId: third,
    });
    await must('POST', `/api/automations/${farApart}/mode`, { mode: 'act' });
    // What was tried is what is confirmed: the version goes with the yes.
    await must('POST', `/api/automations/${third}/mode`, { mode: 'act', confirm: true, hash: tried.hash });
    await must('POST', `/api/automations/${night}/mode`, { mode: 'off' });
    seedAutomationRuns(
      { farApart, third, afterConfirm, night },
      { mira: person('Mira'), odile: person('Odile'), tobi: person('Tobi'), pavel: person('Pavel') },
    );
    await get('/api/automations');
    await get('/api/automations/runs?before=1000000&limit=25');
    // The test of a rule is a recording of one rule of each kind; the demo answers a test with the one of
    // its trigger.
    const view = (await call('GET', '/api/automations')).data;
    for (const trigger of ['signalRaised', 'signalConfirmed', 'streamStarted']) {
      const r = view.rules.find((x) => x.definition.trigger === trigger);
      const answer = await must('POST', '/api/automations/preview', {
        definition: r.definition,
        limits: r.limits,
        days: 30,
      });
      mutations[`POST /api/automations/preview#${trigger}`] = { status: 200, body: answer };
    }
  }

  // The log: its history (seeded with earlier dates), the whole list (the demo cuts each view out of it),
  // the timelines, and the case file of every entry.
  {
    seedViolations();
    const log = await get('/api/violations?limit=100');
    for (const range of [30, 90, 365]) await get(`/api/violations/timeline?range=${range}`);
    const people = new Set(log.events.map((e) => e.person?.id).filter(Boolean));
    for (const id of people) {
      for (const range of [30, 90, 365]) await get(`/api/violations/timeline?person=${id}&range=${range}`);
    }
    await get('/api/violations/settings');
    for (const e of log.events) await get(`/api/violations/${e.id}`);
  }

  // ----------------------------------------------------------- clean up
  let out = JSON.stringify({ capturedAt: new Date().toISOString(), fixtures, mutations }, null, 1);
  for (const [from, to] of HOSTS) out = out.split(from).join(to);
  // Stable ids keep a new capture's diff small.
  const uuids = new Map();
  out = out.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
    if (!uuids.has(id)) uuids.set(id, `00000000-0000-4000-8000-${String(uuids.size + 1).padStart(12, '0')}`);
    return uuids.get(id);
  });
  out = out.replace(/"csrfToken": ?"[^"]*"/g, '"csrfToken": "demo"');
  // Players in the home network show their address in the live view: a documentation range, never a real one.
  out = out.split('192.168.1.').join('192.0.2.');
  if (out.includes('127.0.0.1')) console.warn('warning: a local address is left in the fixtures');
  if (out.includes(dataDir) || out.includes(tmpdir()))
    throw new Error('a local path is left in the fixtures');
  writeFileSync(OUT, `${out}\n`);
  console.log(`wrote ${Object.keys(fixtures).length} answers to ${path.relative(root, OUT)}`);
} finally {
  stop();
  // DEMO_KEEP_DATA=1 leaves the database to look at.
  if (process.env.DEMO_KEEP_DATA) console.log(`kept ${dataDir}`);
  else
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      // Windows keeps the database locked a moment after the server stops; the folder is in the temp directory.
      console.warn(`could not remove ${dataDir}: ${err.code}`);
    }
}

/** Makes the accounts of the capture's database `days` old, so a test of a month has a month to look at. */
function backdateInstall(days) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  db.pragma('busy_timeout = 5000');
  db.prepare('UPDATE users SET created_at = ?').run(new Date(Date.now() - days * 86_400_000).toISOString());
  db.close();
}

/**
 * A month of invented firings for the Automations page, written straight into the database: Wardarr only logs
 * what really happened. People are the invented ones of the demo; no address appears anywhere in a row.
 */
function seedAutomationRuns(rules, who) {
  const require = createRequire(path.join(root, 'apps/server/package.json'));
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dataDir, 'wardarr.db'));
  db.pragma('busy_timeout = 5000');
  const now = Date.now();
  const DAY = 86_400_000;
  const HOUR = 3_600_000;
  const insert = db.prepare(
    `INSERT INTO automation_runs (at, rule_id, rule_name, trigger, person_id, person_name, outcome, held, cause, results, ended, count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const signal = (rule, confidence, count, signalId) => ({
    kind: 'signal',
    signalId,
    rule,
    confidence,
    count,
  });
  const watching = (title, subtitle, delivery, person) => ({
    kind: 'stream',
    title,
    subtitle,
    server: 'Jellyfin',
    delivery,
    user: null,
    open: { person, server: person + 1 },
  });
  const row = (ago, rule, name, trigger, p, outcome, held, cause, results, count = 1) =>
    insert.run(
      new Date(now - ago).toISOString(),
      rule,
      name,
      trigger,
      p.id,
      p.name,
      outcome,
      held,
      JSON.stringify(cause),
      JSON.stringify(results),
      0,
      count,
    );
  const tell = { action: 'notify', result: 'sent', sent: 2, channels: 2 };
  // The signals the log's rows came from, so that a test of these rules on the last days says what the log says.
  const detected = db.prepare(
    `INSERT INTO signals (rule, viewer_id, key, first_at, last_at, count, confidence, score, evidence, status, status_at, status_by, detected_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, '{}', ?, ?, ?, ?, ?)`,
  );
  const seen = (ago, rule, p, key, confidence, count, confirmed = false) => {
    const at = new Date(now - ago).toISOString();
    detected.run(
      rule,
      p.id,
      key,
      at,
      at,
      count,
      confidence,
      confirmed ? 'confirmed' : 'new',
      confirmed ? at : null,
      confirmed ? 'Demo' : null,
      at,
      at,
    );
  };
  const asked = { action: 'message', result: 'sent', server: 'Jellyfin' };
  db.transaction(() => {
    seen(26 * DAY + 3 * HOUR, 'concurrentPlaces', who.mira, 'demo-a1', 'medium', 2);
    seen(19 * DAY + 5 * HOUR, 'impossibleTravel', who.odile, 'demo-a2', 'high', 1);
    seen(12 * DAY + HOUR, 'concurrentPlaces', who.mira, 'demo-a3', 'high', 3);
    seen(12 * DAY + 30 * 60_000, 'concurrentPlaces', who.mira, 'demo-a4', 'high', 4);
    seen(4 * DAY + 2 * HOUR, 'impossibleTravel', who.odile, 'demo-a5', 'medium', 2);
    seen(2 * HOUR, 'concurrentPlaces', who.tobi, 'demo-a6', 'medium', 2);
    seen(15 * DAY + 2 * HOUR, 'concurrentStreams', who.odile, 'demo-c1', 'high', 1, true);
    seen(6 * DAY + 5 * HOUR, 'concurrentStreams', who.pavel, 'demo-c2', 'medium', 2, true);
    const a = ['Far apart', 'signalRaised'];
    row(
      26 * DAY + 3 * HOUR,
      rules.farApart,
      ...a,
      who.mira,
      'fired',
      null,
      signal('concurrentPlaces', 'medium', 2, 11),
      [tell],
    );
    row(
      19 * DAY + 5 * HOUR,
      rules.farApart,
      ...a,
      who.odile,
      'fired',
      null,
      signal('impossibleTravel', 'high', 1, 12),
      [tell],
    );
    row(
      12 * DAY + HOUR,
      rules.farApart,
      ...a,
      who.mira,
      'fired',
      null,
      signal('concurrentPlaces', 'high', 3, 13),
      [tell],
    );
    row(
      12 * DAY,
      rules.farApart,
      ...a,
      who.mira,
      'held',
      'cooldown',
      signal('concurrentPlaces', 'high', 4, 13),
      [],
      3,
    );
    row(
      4 * DAY + 2 * HOUR,
      rules.farApart,
      ...a,
      who.odile,
      'fired',
      null,
      signal('impossibleTravel', 'medium', 2, 14),
      [tell],
    );
    row(
      2 * HOUR,
      rules.farApart,
      ...a,
      who.tobi,
      'fired',
      null,
      signal('concurrentPlaces', 'medium', 2, 15),
      [tell],
    );

    const b = ['A third stream', 'streamStarted'];
    const third = (title, sub) => watching(title, sub, 'direct', 3);
    row(
      21 * DAY + 2 * HOUR,
      rules.third,
      ...b,
      who.odile,
      'fired',
      null,
      third('The Salt Archive', 'S01E04'),
      [asked],
    );
    row(
      14 * DAY + 4 * HOUR,
      rules.third,
      ...b,
      who.odile,
      'fired',
      null,
      third('Kestrel Station', 'S02E01'),
      [asked],
    );
    row(9 * DAY + HOUR, rules.third, ...b, who.mira, 'fired', null, third('Lanternfall', 'S03E02'), [
      { action: 'message', result: 'gone', server: 'Jellyfin' },
    ]);
    row(
      3 * DAY + 6 * HOUR,
      rules.third,
      ...b,
      who.odile,
      'fired',
      null,
      third('Sunrise: A Song of Two Humans', null),
      [asked],
    );

    const c = ['End it once I confirm', 'signalConfirmed'];
    const wouldEnd = [
      { action: 'notify', result: 'watch' },
      { action: 'end', result: 'watch' },
    ];
    row(
      15 * DAY + 2 * HOUR,
      rules.afterConfirm,
      ...c,
      who.odile,
      'watched',
      null,
      signal('concurrentStreams', 'high', 1, 16),
      wouldEnd,
    );
    row(
      6 * DAY + 5 * HOUR,
      rules.afterConfirm,
      ...c,
      who.pavel,
      'watched',
      null,
      signal('concurrentStreams', 'medium', 2, 17),
      wouldEnd,
    );

    const d = ['Converted at night', 'streamStarted'];
    const late = (title, sub) => watching(title, sub, 'converted', 1);
    row(23 * DAY + 2 * HOUR, rules.night, ...d, who.tobi, 'fired', null, late('Lanternfall', 'S01E02'), [
      tell,
    ]);
    row(17 * DAY + 3 * HOUR, rules.night, ...d, who.tobi, 'fired', null, late('The Salt Archive', 'S02E03'), [
      tell,
    ]);
    row(
      8 * DAY + HOUR,
      rules.night,
      ...d,
      who.mira,
      'fired',
      null,
      late('Sunrise: A Song of Two Humans', null),
      [tell],
    );
  })();
  db.close();
}

/**
 * Adds a month of finished searches to an instance (newest first, after the
 * real ones) and sets its stats from the whole list. The view shows the
 * newest 50, like the server.
 */
function inventSearches(inst, n, now) {
  // Demo titles per app, in the shape the server's hunting lists name them.
  const HUNT_TITLES = {
    sonarr: [
      'Lanternfall – Lanternfall S02E01',
      'Lanternfall – Lanternfall S02E02',
      'Kestrel Station – S01',
      'The Salt Archive – The Salt Archive S02E06',
      'Kestrel Station – Kestrel Station S01E03',
    ],
    radarr: [
      'Sunrise: A Song of Two Humans (1927)',
      'A Trip to the Moon (1902)',
      'Orphans of the Storm (1921)',
      'Nanook of the North (1922)',
      'The Great Train Robbery (1903)',
    ],
    lidarr: ['The Lamplighters – Night Shift', 'The Lamplighters – Tidewater', 'Marrow & Pine – Low Tide'],
  };
  const titles = HUNT_TITLES[inst.adapter] ?? HUNT_TITLES.radarr;
  const finished = 14 + n * 3;
  const found = Math.round(finished * (0.42 + n * 0.05));
  const imported = Math.round(found * 0.7);
  const real = inst.searches ?? [];
  let id = Math.max(0, ...real.map((s) => s.id)) + 1;
  // A fixed shuffle, so imports and misses are spread over the month.
  const order = Array.from({ length: finished }, (_, i) => i).sort(
    (a, b) => ((a * 7) % finished) - ((b * 7) % finished),
  );
  const resultAt = (i) => {
    const rank = order.indexOf(i);
    return rank < imported ? 'imported' : rank < found ? 'grabbed' : 'nothing';
  };
  const invented = Array.from({ length: finished }, (_, i) => ({ i, result: resultAt(i) }));
  const extra = invented.map(({ i, result }) => {
    const title = titles[(i + n) % titles.length];
    const cutoff = i % 4 === 3;
    return {
      id: id++,
      key: `demo:${inst.adapter}:${i}`,
      title,
      list: cutoff ? 'cutoff' : 'missing',
      reason: { key: cutoff ? 'hunting.reason.upgradeNeverSearched' : 'hunting.reason.neverSearched' },
      at: new Date(now - (i + 1) * (29 / finished) * 86_400_000).toISOString(),
      manual: false,
      result,
    };
  });
  const all = [...real, ...extra];
  const done = all.filter((s) => s.result !== 'pending');
  const hits = done.filter((s) => ['grabbed', 'imported', 'failed'].includes(s.result)).length;
  inst.searches = all.slice(0, 50);
  inst.stats = {
    searches: all.length,
    finished: done.length,
    found: hits,
    imported: done.filter((s) => s.result === 'imported').length,
    rate: done.length ? hits / done.length : null,
  };
}

/**
 * Invents a fortnight of the cleaner's work for one instance: each strike,
 * removal and import is a history entry, and the day counts are counted from
 * those entries the way the server counts them. Today stays as captured.
 */
function inventCleanerDays(inst, n, activity, history) {
  if (!activity?.days || !history?.entries) return;
  const RELEASES = {
    sonarr: [
      'Lanternfall.S02E01.1080p.WEB.H264',
      'Kestrel.Station.S01E03.1080p.WEB.H264',
      'The.Salt.Archive.S02E06.1080p.WEB.H264',
    ],
    radarr: [
      'Sunrise.A.Song.of.Two.Humans.1927.1080p.BluRay.x264-EXAMPLE',
      'A.Trip.to.the.Moon.1902.Hand.Colored.2160p.WEB',
      'Orphans.of.the.Storm.1921.Restored.2160p.WEB.H265',
    ],
    lidarr: ['The Lamplighters-Night Shift', 'Marrow & Pine-Low Tide'],
  };
  const titles = RELEASES[inst.adapter] ?? RELEASES.radarr;
  const preview = inst.config?.dryRun !== false;
  const max = inst.config?.maxStrikes ?? 4;
  let id = 1000 + n * 100;
  const invented = [];
  const days = activity.days.map((d, i) => {
    if (i === activity.days.length - 1) return d;
    const strikes = (i * 7 + n * 3) % 5;
    const removals = (i + n) % 4 === 0 ? 1 : 0;
    const imports = inst.adapter !== 'lidarr' && (i * 3 + n) % 6 === 0 ? 1 : 0;
    const at = (h) => `${d.day}T${String(h).padStart(2, '0')}:15:00.000Z`;
    const entry = (k, h, kind, rule, reason, dryRun) => ({
      id: id++,
      instanceId: inst.instanceId,
      at: at(h),
      downloadKey: `demo-history-${n}-${i}-${k}`,
      title: titles[(i + k) % titles.length],
      kind,
      rule,
      reason,
      dryRun,
      ok: true,
      error: null,
      actorUserId: null,
    });
    for (let k = 0; k < strikes; k++)
      invented.push(
        entry(
          k,
          6 + k * 3,
          'strike',
          k % 2 ? 'stalled' : 'failed',
          {
            key: `cleaner.reason.${k % 2 ? 'stalled' : 'failed'}`,
            // The last strike is never a strike entry: the engine records it as the removal.
            params: { strikes: (k % (max - 1)) + 1, max },
          },
          preview,
        ),
      );
    for (let k = 0; k < removals; k++)
      invented.push(
        entry(9 + k, 20, 'removeBlocklist', 'failed', { key: 'cleaner.reason.removeUnmatched' }, preview),
      );
    for (let k = 0; k < imports; k++)
      invented.push(
        entry(
          20 + k,
          18,
          'import',
          'manual',
          { key: 'cleaner.reason.manualImport', params: { count: 1 } },
          false,
        ),
      );
    return {
      ...d,
      strikes,
      removed: preview ? 0 : removals,
      wouldRemove: preview ? removals : 0,
      imported: imports,
    };
  });
  activity.days = days;
  history.entries = [...history.entries, ...invented.sort((a, b) => b.at.localeCompare(a.at))].slice(0, 100);
}
