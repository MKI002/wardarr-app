import { describe, expect, it } from 'vitest';
import {
  briefOf,
  bucketAt,
  csvCell,
  eventLabel,
  csvRow,
  GROUP_KINDS,
  GROUPS,
  lastMonths,
  markOf,
  monthStart,
  normalizeLogSettings,
  summarize,
  type SignalEvidence,
} from '../src/index.js';

const evidence = (places: string[]): SignalEvidence => ({
  plays: places.map((place, i) => ({
    id: i,
    start: '2026-05-01T10:00:00.000Z',
    end: '2026-05-01T11:00:00.000Z',
    title: 'Example Film',
    subtitle: null,
    server: 'Example Server',
    device: 'Living room TV',
    deviceId: 1,
    asn: 64496,
    place: place === 'home' ? place : `at:PT|Example%20Coast|${place}`,
    level: 'city',
    country: 'PT',
    region: 'Example Coast',
    city: place,
    network: 'Example Fibre',
    radiusKm: 10,
  })),
  facts: { apartKm: 1200 },
  caveats: ['vpnPossible'],
});

describe('what a mark is', () => {
  it('draws detections and decisions, and nothing else', () => {
    expect(markOf('raised', null)).toBe('raised');
    expect(markOf('again', null)).toBe('raised');
    expect(markOf('status', 'confirmed')).toBe('confirmed');
    expect(markOf('status', 'new')).toBe('reopened');
    expect(markOf('status', null)).toBeNull();
    for (const k of ['ended', 'note', 'exception', 'settings', 'export', 'action'] as const)
      expect(markOf(k, 'confirmed')).toBeNull();
  });

  it('has a group for everything the page can ask for', () => {
    for (const g of GROUPS) expect(GROUP_KINDS[g]).toBeDefined();
    expect(GROUP_KINDS.confirmed).toEqual({ kinds: ['status'], to: 'confirmed' });
  });
});

describe('the brief', () => {
  it('keeps the numbers and the two ends of the evidence, not the sessions', () => {
    const b = briefOf({
      confidence: 'high',
      count: 3,
      firstAt: 'a',
      lastAt: 'b',
      evidence: evidence(['Port Alder', 'Lindenau', 'Saltmarsh']),
    });
    // The country and nothing finer: the evidence's places are towns here, and the brief keeps `at:PT||`.
    expect(b.ends.map((e) => e.place)).toEqual(['at:PT||', 'at:PT||']);
    expect(b.ends.map((e) => e.level)).toEqual(['country', 'country']);
    expect(b.facts).toEqual({ apartKm: 1200 });
    expect(JSON.stringify(b)).not.toContain('Example Film');
    expect(JSON.stringify(b)).not.toContain('Living room TV');
  });

  it('stops any place at the country, even when the country is not known', () => {
    const e = evidence(['Port Alder']);
    e.plays[0]!.country = null;
    const b = briefOf({ confidence: 'low', count: 1, firstAt: 'a', lastAt: 'b', evidence: e });
    expect(b.ends[0]).toMatchObject({ place: 'at:||', level: 'country', country: null, city: null });
    expect(JSON.stringify(b)).not.toContain('Port');
    expect(JSON.stringify(b)).not.toContain('Example Coast');
  });

  it('keeps no town, region or network, and a kind of place as it is', () => {
    const e = evidence(['Port Alder', 'home']);
    e.plays[1]!.level = 'class';
    const b = briefOf({ confidence: 'low', count: 1, firstAt: 'a', lastAt: 'b', evidence: e });
    const text = JSON.stringify(b);
    for (const word of ['Port Alder', 'Example Coast', 'Example Fibre']) expect(text).not.toContain(word);
    expect(b.ends[0]).toEqual({
      place: 'at:PT||',
      level: 'country',
      country: 'PT',
      region: null,
      city: null,
      network: null,
    });
    expect(b.ends[1]).toMatchObject({ place: 'home', level: 'class', city: null, network: null });
  });

  it('keeps no network name or number, and no subject that is not a country', () => {
    const geo = (facts: SignalEvidence['facts']) =>
      briefOf({
        confidence: 'low',
        count: 1,
        firstAt: 'a',
        lastAt: 'b',
        evidence: { ...evidence(['home']), facts },
      }).facts;
    const base = { plays: 5, days: 3, country: 'PT', asn: 64496, network: 'Example Net' };
    // Hosting: the subject is the AS number or the network's name.
    expect(geo({ ...base, reason: 'hosting', subject: 'AS64496' })).toEqual({
      reason: 'hosting',
      plays: 5,
      days: 3,
      country: 'PT',
    });
    expect(geo({ ...base, reason: 'hosting', subject: 'Example Net' })).not.toHaveProperty('subject');
    // Denied: an entry the admin typed may be a region or a network; a country stays.
    expect(geo({ ...base, reason: 'deny', subject: 'AS64496' })).not.toHaveProperty('subject');
    expect(geo({ ...base, reason: 'deny', subject: 'PT:Example Coast' })).not.toHaveProperty('subject');
    expect(geo({ ...base, reason: 'deny', subject: 'PT' })).toMatchObject({ subject: 'PT' });
    expect(geo({ ...base, reason: 'allow', subject: 'PT' })).toMatchObject({ subject: 'PT' });
    for (const f of [
      geo({ ...base, reason: 'hosting', subject: 'Example Net' }),
      geo({ ...base, reason: 'deny', subject: 'AS64496' }),
    ]) {
      expect(JSON.stringify(f)).not.toContain('Example Net');
      expect(JSON.stringify(f)).not.toContain('64496');
    }
  });

  it('copes with one session and with none', () => {
    const one = briefOf({
      confidence: 'low',
      count: 1,
      firstAt: 'a',
      lastAt: 'b',
      evidence: evidence(['Port Alder']),
    });
    expect(one.ends).toHaveLength(1);
    const none = briefOf({ confidence: 'low', count: 1, firstAt: 'a', lastAt: 'b', evidence: evidence([]) });
    expect(none.ends).toEqual([]);
  });
});

describe('months', () => {
  it('counts back across a year end', () => {
    expect(lastMonths('2026-02-10T00:00:00Z', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(lastMonths('2026-12-31T23:59:59Z', 1)).toEqual(['2026-12']);
  });
  it('starts a month at its first instant', () => {
    expect(monthStart('2026-03-17T08:00:00.000Z')).toBe('2026-03-01T00:00:00.000Z');
  });
});

describe('the settings', () => {
  it('are bounded, and a confirmed case is never kept for less than the rest', () => {
    expect(normalizeLogSettings(undefined)).toEqual({ keepDays: 730, confirmedDays: 0 });
    expect(normalizeLogSettings({ keepDays: 1, confirmedDays: 5 })).toEqual({
      keepDays: 90,
      confirmedDays: 90,
    });
    // Shorter than the keep time would change nothing, so it is the keep time.
    expect(normalizeLogSettings({ keepDays: 365, confirmedDays: 200 })).toEqual({
      keepDays: 365,
      confirmedDays: 365,
    });
    expect(normalizeLogSettings({ keepDays: 99999, confirmedDays: 99999 })).toEqual({
      keepDays: 3650,
      confirmedDays: 7300,
    });
    expect(normalizeLogSettings({ keepDays: 'x', confirmedDays: NaN })).toEqual({
      keepDays: 730,
      confirmedDays: 0,
    });
  });
});

describe('a CSV file', () => {
  it('quotes what needs it', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell('crlf\r\nline')).toBe('"crlf\nline"');
  });

  it('never lets a title or a note run as a formula', () => {
    for (const evil of ['=HYPERLINK("http://x.test")', '+1+1', '-2+3', '@SUM(A1)', '\tx'])
      expect(csvCell(evil).replace(/^"/, '').startsWith("'")).toBe(true);
    expect(csvCell('=1+1')).toBe("'=1+1");
    // Each of the first characters a spreadsheet reads as a formula, a line break included.
    for (const c of ['=', '+', '-', '@', '\t', '\r']) {
      const cell = csvCell(`${c}x`).replace(/^"/, '');
      expect(cell.startsWith("'"), JSON.stringify(c)).toBe(true);
    }
    expect(csvCell('\rcmd')).toBe('"\'\ncmd"');
    expect(csvCell('a=1')).toBe('a=1');
  });

  it('writes numbers as they are and nothing for nothing', () => {
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(NaN)).toBe('');
    expect(csvCell(true)).toBe('true');
    expect(csvRow(['a', 1, null, '=b'])).toBe("a,1,,'=b\r\n");
  });
});

describe('finding a bucket again', () => {
  const buckets = [
    { from: '2026-05-01T00:00:00.000Z', to: '2026-05-08T00:00:00.000Z' },
    { from: '2026-05-08T00:00:00.000Z', to: '2026-05-15T00:00:00.000Z' },
  ];
  it('is by containment, from inclusive and to exclusive', () => {
    expect(bucketAt(buckets, '2026-05-08T00:00:00.000Z')).toBe(1);
    expect(bucketAt(buckets, '2026-05-14T23:59:59.999Z')).toBe(1);
    expect(bucketAt(buckets, '2026-05-15T00:00:00.000Z')).toBe(-1);
    expect(bucketAt(buckets, '2026-05-03T12:00:00.000Z')).toBe(0);
    expect(bucketAt(buckets, undefined)).toBe(-1);
  });
});

describe('words in a file', () => {
  it('names what happened and says the sentence of a detection, in English', () => {
    expect(eventLabel('status', 'confirmed')).toBe('Confirmed');
    expect(eventLabel('status', 'new')).toBe('Reopened');
    expect(eventLabel('raised', null)).toBe('Found');
    const b = briefOf({
      confidence: 'high',
      count: 1,
      firstAt: 'a',
      lastAt: 'b',
      evidence: { ...evidence(['x', 'y']), facts: { apartKm: 1200, overlapMinutes: 44 } },
    });
    expect(summarize('concurrentPlaces', b)).toBe(
      'Streams open at once in Portugal and Portugal, 1200 km apart, for 44 minutes.',
    );
    expect(summarize('dormancy', { ...b, facts: { daysSince: 140, threshold: 120 } })).toBe(
      'No play for 140 days. The limit is 120.',
    );
    // A network is never named: the brief does not hold it, and the sentence does not ask for it.
    const geo = (facts: SignalEvidence['facts']) =>
      summarize(
        'geography',
        briefOf({
          confidence: 'low',
          count: 1,
          firstAt: 'a',
          lastAt: 'b',
          evidence: { ...evidence(['home']), facts },
        }),
      );
    const n = { plays: 5, days: 3, asn: 64496, network: 'Example Net', country: 'PT' };
    expect(geo({ ...n, reason: 'hosting', subject: 'AS64496' })).toBe(
      'Played from a hosting network. 5 plays on 3 days.',
    );
    expect(geo({ ...n, reason: 'deny', subject: 'AS64496' })).toBe(
      'Played from a place you do not allow. 5 plays on 3 days.',
    );
    expect(geo({ ...n, reason: 'deny', subject: 'PT' })).toBe(
      'Played from Portugal, which you do not allow. 5 plays on 3 days.',
    );
    expect(geo({ ...n, reason: 'allow', subject: 'PT' })).toBe(
      'Played from Portugal, outside the countries you allow. 5 plays on 3 days.',
    );
    // A number that is not there is a question mark, never a confident zero.
    expect(summarize('concurrentStreams', { ...b, facts: {} })).toBe(
      '? streams at once for ? minutes. The limit is ?.',
    );
  });
});
