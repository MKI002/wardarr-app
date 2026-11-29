import { describe, expect, it } from 'vitest';
import { RULE_CATALOG, groupSignals, type Signal } from '../src/index.js';
import { t } from './render.js';

const sonarr = { id: 's1', name: 'Sonarr', adapter: 'sonarr' };
const sonarr4k = { id: 's2', name: 'Sonarr 4K', adapter: 'sonarr' };

function health(
  instance: typeof sonarr,
  source: string,
  message: string,
  extra: Partial<Signal> = {},
): Signal {
  return { origin: 'service', instance, kind: 'health', source, level: 'warning', message, ...extra };
}

describe('catalog rules', () => {
  it('splits a message naming several indexers into one group per indexer', () => {
    const groups = groupSignals(
      [
        health(
          sonarr,
          'IndexerStatusCheck',
          'Indexers unavailable due to failures: Alpha (Prowlarr), Beta (Prowlarr)',
        ),
      ],
      RULE_CATALOG,
    );
    expect(groups.map((g) => g.fingerprint).sort()).toEqual([
      'indexer-unavailable:alpha',
      'indexer-unavailable:beta',
    ]);
  });

  it('detects localized messages through the check name', () => {
    const groups = groupSignals(
      [
        health(
          sonarr,
          'IndexerLongTermStatusCheck',
          'Indexer seit mehr als 6 Stunden nicht verfügbar: Alpha (Prowlarr)',
        ),
      ],
      RULE_CATALOG,
    );
    expect(groups[0]!.fingerprint).toBe('indexer-unavailable:alpha');
  });

  it('treats "all indexers" as a critical problem of the app', () => {
    const [g] = groupSignals(
      [health(sonarr, 'IndexerStatusCheck', 'All indexers are unavailable due to failures')],
      RULE_CATALOG,
    );
    expect(g!.ruleId).toBe('all-indexers-unavailable');
    expect(g!.severity).toBe('critical');
  });

  it('groups a failing download client across apps', () => {
    const groups = groupSignals(
      [
        health(
          sonarr,
          'DownloadClientStatusCheck',
          'Download clients unavailable due to failures: ExampleClient',
        ),
        health(
          sonarr4k,
          'DownloadClientCheck',
          'Unable to communicate with ExampleClient. Connection refused',
        ),
      ],
      RULE_CATALOG,
    );
    expect(groups).toHaveLength(1);
    expect(t(groups[0]!.affected)).toBe('Sonarr, Sonarr 4K');
  });

  it('puts unknown messages into their own group with the original text', () => {
    const msg = 'Something entirely new happened';
    const [g] = groupSignals(
      [health(sonarr, 'BrandNewCheck', msg, { wikiUrl: 'https://wiki.example.test/x' })],
      RULE_CATALOG,
      { webUrl: () => 'https://sonarr.example.test/system/status', findIndexer: () => undefined },
    );
    expect(g!.ruleId).toBe('unknown');
    expect(g!.details[0]!.message).toBe(msg);
    expect(g!.actions.map((a) => a.id)).toEqual(['open-instance', 'open-wiki', 'recheck', 'mute']);
  });

  it('puts all unrecognized messages of one check into one card', () => {
    const groups = groupSignals(
      [
        health(sonarr, 'BrandNewCheck', 'Value 12 is odd'),
        health(sonarr, 'BrandNewCheck', 'Something else broke'),
        health(sonarr, 'OtherNewCheck', 'A third thing'),
      ],
      RULE_CATALOG,
    );
    expect(groups).toHaveLength(2);
    const g = groups.find((x) => x.fingerprint === 'unknown:sonarr:BrandNewCheck')!;
    expect(g.details.map((d) => d.message)).toEqual(['Value 12 is odd', 'Something else broke']);
    expect(t(g.title)).toBe('2 unrecognized messages from Sonarr');
    expect(t(g.explanation)).toContain('these messages');
  });

  it('groups the same unknown message across instances of one service type', () => {
    const groups = groupSignals(
      [
        health(sonarr, 'BrandNewCheck', 'Value 12 is odd'),
        health(sonarr4k, 'BrandNewCheck', 'Value 13 is odd'),
      ],
      RULE_CATALOG,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.instances).toHaveLength(2);
  });

  it('marks updates as info even when the app reports a warning', () => {
    const [g] = groupSignals(
      [
        health(sonarr, 'UpdateCheck', 'Neues Update verfügbar: v9.9.9', {
          wikiUrl: 'https://wiki.example.test/sonarr#new-update-is-available',
        }),
      ],
      RULE_CATALOG,
    );
    expect(g!.ruleId).toBe('update-available');
    expect(g!.severity).toBe('info');
  });

  it('does not treat other UpdateCheck messages as updates', () => {
    const [g] = groupSignals(
      [
        health(sonarr, 'UpdateCheck', 'Cannot install update because startup folder is not writable', {
          wikiUrl: 'https://wiki.example.test/sonarr#cannot-install-update',
        }),
      ],
      RULE_CATALOG,
    );
    expect(g!.ruleId).toBe('unknown');
  });

  it('counts a season pack once in failed downloads', () => {
    const failed = (title: string): Signal => ({
      origin: 'service',
      instance: sonarr,
      kind: 'queueItem',
      level: 'warning',
      message: title,
      data: { state: 'failed', title, mediaKind: 'episode', downloadId: 'PACK1' },
    });
    const [g] = groupSignals([failed('Example Show S01E01'), failed('Example Show S01E02')], RULE_CATALOG);
    expect(t(g!.title)).toBe('1 download failed in Sonarr');
  });

  it('every rule output has translations', () => {
    const signals: Signal[] = [
      health(sonarr, 'RootFolderCheck', 'Missing root folder: /media/example'),
      health(sonarr, 'RemotePathMappingCheck', 'Remote download client places downloads in /downloads'),
      health(sonarr, 'IndexerRssCheck', 'No indexers available with RSS sync enabled'),
      health(sonarr, 'IndexerSearchCheck', 'No indexers available with Automatic Search enabled'),
      {
        origin: 'service',
        instance: sonarr4k,
        kind: 'connection',
        level: 'error',
        message: 'timeout',
        data: { errorKind: 'timeout' },
      },
      {
        origin: 'service',
        instance: { id: 'r', name: 'Radarr', adapter: 'radarr' },
        kind: 'connection',
        level: 'error',
        message: '401',
        data: { errorKind: 'unauthorized' },
      },
    ];
    for (const g of groupSignals(signals, RULE_CATALOG)) {
      for (const m of [g.title, g.affected, g.explanation, g.fix, ...g.actions.map((a) => a.label)]) {
        expect(() => t(m)).not.toThrow();
      }
      for (const a of g.actions) for (const s of a.steps ?? []) expect(() => t(s)).not.toThrow();
    }
  });
});

describe('download client rules', () => {
  const qbit = { id: 'q1', name: 'qBittorrent', adapter: 'qbittorrent' };
  const tr = { id: 't1', name: 'Transmission', adapter: 'transmission' };
  const sab = { id: 'n1', name: 'SABnzbd', adapter: 'sabnzbd' };

  function dl(
    instance: typeof qbit,
    source: string,
    level: Signal['level'],
    data?: Record<string, unknown>,
  ): Signal {
    return { origin: 'service', instance, kind: 'health', source, level, message: source, data };
  }

  it('turns a disconnected client into a critical issue and a closed port into a warning', () => {
    const groups = groupSignals(
      [
        dl(qbit, 'Downloader.connection', 'error', { status: 'disconnected' }),
        dl({ ...qbit, id: 'q2', name: 'qBittorrent 2' }, 'Downloader.connection', 'warning', {
          status: 'firewalled',
        }),
      ],
      RULE_CATALOG,
    );
    const byRule = Object.fromEntries(groups.map((g) => [g.ruleId, g]));
    expect(byRule['downloader-offline']!.severity).toBe('critical');
    expect(t(byRule['downloader-offline']!.title)).toBe('qBittorrent has no network connection');
    expect(byRule['downloader-port-closed']!.severity).toBe('warning');
    expect(t(byRule['downloader-port-closed']!.title)).toBe('Incoming port of qBittorrent 2 is closed');
  });

  it('collects tracker errors of one client into one issue with one item per torrent', () => {
    const groups = groupSignals(
      [
        dl(tr, 'Downloader.trackerError', 'warning', {
          name: 'Example.Show.S01E01',
          reason: 'Unregistered torrent',
        }),
        dl(tr, 'Downloader.trackerError', 'warning', { name: 'Sample.Movie.2021', reason: 'timed out' }),
      ],
      RULE_CATALOG,
    );
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.fingerprint).toBe('tracker-errors:t1');
    expect(t(g.title)).toBe('2 torrents in Transmission have tracker errors');
    expect(t(g.affected)).toBe('2 torrents');
    expect(g.explanation.key).toBe('issues.trackerErrors.explanationUnregistered');
    expect(g.items.map((i) => i.label)).toEqual(['Example.Show.S01E01', 'Sample.Movie.2021']);
    expect(t(g.items[0]!.info!)).toBe('Unregistered torrent');
  });

  it('keeps a paused client calm and flags a used-up quota', () => {
    const groups = groupSignals(
      [
        dl(sab, 'Downloader.paused', 'info'),
        dl({ id: 'z1', name: 'NZBGet', adapter: 'nzbget' }, 'Downloader.quota', 'warning'),
      ],
      RULE_CATALOG,
    );
    const byRule = Object.fromEntries(groups.map((g) => [g.ruleId, g]));
    expect(byRule['downloader-paused']!.severity).toBe('info');
    expect(t(byRule['downloader-paused']!.title)).toBe('Downloads in SABnzbd are paused');
    expect(byRule['downloader-quota']!.severity).toBe('warning');
  });

  // Texts exactly as SABnzbd writes them into its warnings list.
  const sabWarning = (message: string, data: Record<string, unknown> = { clearable: true }): Signal => ({
    origin: 'service',
    instance: sab,
    kind: 'health',
    source: 'Warnings',
    level: 'warning',
    message,
    data,
  });
  const encrypted = (job: string) =>
    sabWarning(`Aborted job "${job}" because of encrypted RAR file (if supplied, all passwords were tried)`);

  it('collects password-protected downloads into one calm issue per client', () => {
    const groups = groupSignals(
      [
        encrypted('Example.Artist-Some.Album-16BIT-WEB-FLAC-2022-GROUP-xpost'),
        encrypted('Example.Artist-Some.Album-16BIT-WEB-FLAC-2022-GROUP'),
        encrypted('Other.Artist-Live.Set-16BIT-WEB-FLAC-2022-GROUP'),
        encrypted('Other.Artist-Live.Set-16BIT-WEB-FLAC-2022-GROUP'),
      ],
      RULE_CATALOG,
      { webUrl: () => 'http://sab.example.test/', findIndexer: () => undefined },
    );
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.fingerprint).toBe('usenet-encrypted:n1');
    expect(g.severity).toBe('info');
    expect(t(g.title)).toBe('3 downloads in SABnzbd were password-protected');
    expect(g.items.map((i) => i.label)).toEqual([
      'Example.Artist-Some.Album-16BIT-WEB-FLAC-2022-GROUP-xpost',
      'Example.Artist-Some.Album-16BIT-WEB-FLAC-2022-GROUP',
      'Other.Artist-Live.Set-16BIT-WEB-FLAC-2022-GROUP',
    ]);
    expect(g.actions.map((a) => a.id)).toEqual([
      'open-gatekeeper',
      'open-instance',
      'clear-warnings',
      'recheck',
      'mute',
    ]);
    const clear = g.actions.find((a) => a.id === 'clear-warnings')!;
    expect(clear.class).toBe('risky');
    expect(clear.instanceId).toBe('n1');
    expect(t(clear.confirm!)).toContain('whole warnings list of SABnzbd');
  });

  it('raises a paused password-protected download to a warning', () => {
    const [g] = groupSignals(
      [
        sabWarning(
          'Paused job "Some.Release" because of encrypted RAR file (if supplied, all passwords were tried)',
        ),
      ],
      RULE_CATALOG,
    );
    expect(g!.ruleId).toBe('usenet-encrypted');
    expect(g!.severity).toBe('warning');
    expect(g!.explanation.key).toBe('issues.usenetEncrypted.explanationPaused');
  });

  it('names the Usenet server that refuses extra connections', () => {
    const groups = groupSignals(
      [
        sabWarning('Server news.example.test reported: 502 Too many connections.'),
        sabWarning('Too many connections to server news.example.test [502 Too many connections]'),
        sabWarning('Server backup.example.test reported: 502 Too many connections.'),
      ],
      RULE_CATALOG,
      {
        webUrl: (_id, target) =>
          target?.kind === 'settings' ? 'http://sab.example.test/config/server/' : 'http://sab.example.test/',
        findIndexer: () => undefined,
      },
    );
    expect(groups.map((g) => g.fingerprint).sort()).toEqual([
      'usenet-connections:n1:backup.example.test',
      'usenet-connections:n1:news.example.test',
    ]);
    const g = groups.find((x) => x.fingerprint.endsWith('news.example.test'))!;
    expect(g.severity).toBe('warning');
    expect(g.details).toHaveLength(2);
    expect(t(g.title)).toBe('news.example.test refuses extra connections');
    expect(t(g.fix)).toContain('Config → Servers');
    expect(g.actions[0]!.href).toBe('http://sab.example.test/config/server/');
  });

  it('recognizes a blocked file type as the block working', () => {
    const [g] = groupSignals(
      [
        sabWarning('In "Some.Release" unwanted extension in RAR file. Unwanted file is setup.exe', {
          clearable: true,
          origin: 'assembler.py:123',
        }),
      ],
      RULE_CATALOG,
    );
    expect(g!.ruleId).toBe('usenet-unwanted-extension');
    expect(g!.severity).toBe('info');
    expect(t(g!.items[0]!.info!)).toBe('Blocked file: setup.exe');
  });

  it('puts every other SABnzbd warning into one card that can be cleared', () => {
    const groups = groupSignals(
      [
        sabWarning('Something new happened to job "A"'),
        sabWarning('Something new happened to job "B"'),
        sabWarning('A completely different warning'),
      ],
      RULE_CATALOG,
    );
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.fingerprint).toBe('unknown:sabnzbd:Warnings');
    expect(g.details).toHaveLength(3);
    expect(t(g.title)).toBe('2 unrecognized messages from SABnzbd');
    expect(g.actions.some((a) => a.kind === 'clearWarnings')).toBe(true);
  });

  it('every download client rule has translations', () => {
    const signals = [
      dl(qbit, 'Downloader.connection', 'error', { status: 'disconnected' }),
      dl(tr, 'Downloader.connection', 'warning', { status: 'firewalled' }),
      dl(tr, 'Downloader.trackerError', 'warning', { name: 'A', reason: 'x' }),
      dl(sab, 'Downloader.paused', 'info'),
      dl(sab, 'Downloader.quota', 'warning'),
      encrypted('X'),
      sabWarning('Paused job "Y" because of encrypted RAR file'),
      sabWarning('Server news.example.test reported: 502 Too many connections.'),
      sabWarning('Too many connections'),
      sabWarning('In "Z" unwanted extension in RAR file. Unwanted file is a.exe'),
    ];
    for (const g of groupSignals(signals, RULE_CATALOG)) {
      expect(g.ruleId).not.toBe('unknown');
      for (const m of [
        g.title,
        g.affected,
        g.explanation,
        g.fix,
        ...g.actions.flatMap((a) => [a.label, ...(a.confirm ? [a.confirm] : [])]),
        ...g.items.flatMap((i) => (i.info ? [i.info] : [])),
      ])
        expect(() => t(m)).not.toThrow();
    }
  });
});
