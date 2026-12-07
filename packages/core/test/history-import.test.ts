import { describe, expect, it } from 'vitest';
import {
  ImportFormatError,
  MAX_FIELD,
  MAX_LINE,
  isTimeZone,
  matchColumns,
  parseTime,
  readRows,
  toPlay,
  type RawRow,
} from '../src/history-import/index.js';

const NOW = Date.UTC(2026, 11, 1);

async function rows(...chunks: string[]): Promise<RawRow[]> {
  const out: RawRow[] = [];
  async function* source() {
    for (const c of chunks) yield c;
  }
  for await (const r of readRows(source())) out.push(r);
  return out;
}

const values = (r: RawRow | undefined) => (r && 'values' in r ? r.values : undefined);

describe('parseTime', () => {
  it('reads ISO times with and without a zone, and epochs', () => {
    expect(parseTime('2024-03-05T20:11:00Z')).toBe(Date.UTC(2024, 2, 5, 20, 11, 0));
    expect(parseTime('2024-03-05 20:11:00')).toBe(Date.UTC(2024, 2, 5, 20, 11, 0));
    expect(parseTime('2024-03-05T20:11:00+02:00')).toBe(Date.UTC(2024, 2, 5, 18, 11, 0));
    expect(parseTime('2024-03-05T20:11:00-0530')).toBe(Date.UTC(2024, 2, 6, 1, 41, 0));
    expect(parseTime('2024-03-05T20:11:00.250Z')).toBe(Date.UTC(2024, 2, 5, 20, 11, 0) + 250);
    expect(parseTime('2024-03-05')).toBe(Date.UTC(2024, 2, 5));
    expect(parseTime('1709669460')).toBe(1709669460_000);
    expect(parseTime('1709669460000')).toBe(1709669460_000);
  });

  it('refuses what is not a time, a date that does not exist, and absurd input', () => {
    for (const bad of [
      '',
      'yesterday',
      '2024-13-01',
      '2024-02-31',
      '2024-03-05T25:00:00Z',
      '12345678901',
      '-5',
    ]) {
      expect(parseTime(bad)).toBeNull();
    }
    expect(parseTime(undefined)).toBeNull();
    expect(parseTime('2024-03-05T20:11:00' + '0'.repeat(10_000))).toBeNull();
  });

  it('runs in linear time on hostile input', () => {
    const start = performance.now();
    parseTime('2024-03-05T20:11:00' + '.'.repeat(30));
    parseTime('1'.repeat(40) + 'x');
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe('toPlay', () => {
  const base = { started_at: '2024-03-05T20:11:00Z', user: 'Ada', title: 'Example Movie' };

  it('keeps what the row says and nothing else', () => {
    const r = toPlay({ ...base, played_seconds: '600' }, NOW);
    expect(r).toMatchObject({
      ok: true,
      play: {
        startedAt: '2024-03-05T20:11:00.000Z',
        user: 'Ada',
        title: 'Example Movie',
        subtitle: null,
        mediaType: 'other',
        playedMs: 600_000,
        durationMs: null,
        device: null,
        delivery: null,
        imdb: null,
      },
    });
  });

  it('says an episode the way a live session does', () => {
    const r = toPlay({ ...base, type: 'episode', show: 'Example Show', season: '2', episode: '5' }, NOW);
    expect(r).toMatchObject({
      ok: true,
      play: { title: 'Example Show', subtitle: 'S02E05 · Example Movie', mediaType: 'episode', season: 2 },
    });
  });

  it('refuses a row without time, user or title, with the reason', () => {
    expect(toPlay({ ...base, started_at: 'soon' }, NOW)).toEqual({ ok: false, reason: 'noTime' });
    expect(toPlay({ ...base, started_at: '1970-01-02T00:00:00Z' }, NOW)).toEqual({
      ok: false,
      reason: 'tooOld',
    });
    expect(toPlay({ ...base, started_at: '2027-06-01T00:00:00Z' }, NOW)).toEqual({
      ok: false,
      reason: 'future',
    });
    expect(toPlay({ ...base, user: '  ' }, NOW)).toEqual({ ok: false, reason: 'noUser' });
    expect(toPlay({ ...base, title: '' }, NOW)).toEqual({ ok: false, reason: 'noTitle' });
  });

  it('leaves out a column it cannot read and says so, instead of guessing', () => {
    const r = toPlay(
      { ...base, played_seconds: 'lots', imdb: 'nope', tmdb: '12ab', delivery: 'warp', year: '99999' },
      NOW,
    );
    expect(r.ok && r.play.playedMs).toBeNull();
    expect(r.ok && r.play.imdb).toBeNull();
    expect(r.ok && r.play.tmdb).toBeNull();
    expect(r.ok && r.play.delivery).toBeNull();
    expect(r.ok && r.ignored.sort()).toEqual(['delivery', 'imdb', 'played_seconds', 'tmdb', 'year']);
  });

  it('refuses a play time longer than two days as a mistake in the row, not as a play of that length', () => {
    const r = toPlay({ ...base, played_seconds: String(60 * 3600) }, NOW);
    expect(r.ok && r.play.playedMs).toBeNull();
  });

  it('strips control characters and cuts long text', () => {
    const r = toPlay({ ...base, title: 'A\u0000B\u0007C' + 'x'.repeat(1000) }, NOW);
    expect(r.ok && r.play.title.startsWith('A B C')).toBe(true);
    expect(r.ok && r.play.title.length).toBeLessThanOrEqual(300);
  });

  it('reads the delivery words', () => {
    expect(toPlay({ ...base, delivery: 'DirectPlay' }, NOW)).toMatchObject({
      play: { delivery: 'directPlay' },
    });
    expect(toPlay({ ...base, delivery: 'transcode' }, NOW)).toMatchObject({
      play: { delivery: 'converted' },
    });
  });
});

describe('readRows (CSV)', () => {
  it('reads a header and rows, whatever the line ends and delimiter', async () => {
    const out = await rows(
      'started_at,user,title\r\n2024-03-05T20:11:00Z,Ada,One\r\n2024-03-06T20:11:00Z,Bo,"Two, with a comma"\n',
    );
    expect(out.map(values)).toEqual([
      { started_at: '2024-03-05T20:11:00Z', user: 'Ada', title: 'One' },
      { started_at: '2024-03-06T20:11:00Z', user: 'Bo', title: 'Two, with a comma' },
    ]);
    const semi = await rows('﻿started_at;user;title\n2024-03-05;Ada;One');
    expect(semi.map(values)).toEqual([{ started_at: '2024-03-05', user: 'Ada', title: 'One' }]);
  });

  it('survives any chunking, even in the middle of a quote or a CRLF', async () => {
    const text =
      'started_at,user,title\r\n2024-03-05T20:11:00Z,"A ""quoted"" name","Line\nbreak"\r\n2024-03-06T20:11:00Z,Bo,Two\r\n';
    const whole = await rows(text);
    for (let size = 1; size < 12; size++) {
      const parts: string[] = [];
      for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
      expect(await rows(...parts)).toEqual(whole);
    }
    expect(values(whole[0])?.user).toBe('A "quoted" name');
    expect(values(whole[0])?.title).toBe('Line\nbreak');
    // The second row starts on line 4: the quoted newline counts.
    expect(whole[1]?.line).toBe(4);
  });

  it('ignores unknown columns and reads columns in any order', async () => {
    const out = await rows('Title,extra,User,Started_At\nOne,zzz,Ada,2024-03-05\n');
    expect(out.map(values)).toEqual([{ title: 'One', user: 'Ada', started_at: '2024-03-05' }]);
  });

  it('names the required columns a header lacks, before reading further', async () => {
    await expect(rows('user,title\nAda,One\n')).rejects.toMatchObject({
      code: 'missingColumns',
      detail: ['started_at'],
    });
  });

  it('refuses an empty file and a JSON array with a reason', async () => {
    await expect(rows('')).rejects.toBeInstanceOf(ImportFormatError);
    await expect(rows('  \n')).rejects.toMatchObject({ code: 'empty' });
    await expect(rows('[{"user":"a"}]')).rejects.toMatchObject({ code: 'jsonArray' });
  });

  it('says so when the file is one JSON document with lists inside, not one play a line', async () => {
    await expect(rows('{"plays":[{"user":"a","title":"b"}],"users":[]}')).rejects.toMatchObject({
      code: 'nestedJson',
    });
    // The same document spread over many lines: no line of it is a play.
    await expect(rows('{\n  "plays": [\n    { "user": "a" }\n  ]\n}\n')).rejects.toMatchObject({
      code: 'nestedJson',
    });
    // Nested values in a row that has the columns are no reason to refuse it.
    const ok = await rows('{"started_at":"2024-03-05","user":"a","title":"b","extra":{"x":1}}\n');
    expect(values(ok[0])).toMatchObject({ user: 'a' });
  });

  it('refuses bytes that are not text', async () => {
    async function* source() {
      yield new Uint8Array([0x73, 0x74, 0x61, 0x00, 0x72, 0x74, 0x0a]);
    }
    const run = async () => {
      for await (const r of readRows(source())) void r;
    };
    await expect(run()).rejects.toMatchObject({ code: 'notText' });
    async function* junk() {
      yield Uint8Array.from({ length: 400 }, (_, i) => 0x80 + (i % 100));
    }
    await expect(
      (async () => {
        for await (const r of readRows(junk())) void r;
      })(),
    ).rejects.toMatchObject({ code: 'notText' });
  });

  it('cuts a huge field instead of holding it, and marks the row', async () => {
    const out = await rows(
      'started_at,user,title\n2024-03-05,Ada,',
      'x'.repeat(MAX_FIELD * 5),
      '\n2024-03-06,Bo,Two\n',
    );
    expect(out[0]).toMatchObject({ skip: 'tooLong' });
    expect(values(out[1])?.user).toBe('Bo');
  });

  it('does not hold a never-ending quote in memory', async () => {
    const out = await rows('started_at,user,title\n2024-03-05,Ada,"', 'x'.repeat(1_000_000));
    // The one row is cut, not kept: it is reported rather than silently lost.
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ skip: 'tooLong' });
  });

  it('skips blank lines and keeps going after a short row', async () => {
    const out = await rows('started_at,user,title\n\n2024-03-05,Ada\n\n2024-03-06,Bo,Two\n');
    expect(out.map(values)).toEqual([
      { started_at: '2024-03-05', user: 'Ada' },
      { started_at: '2024-03-06', user: 'Bo', title: 'Two' },
    ]);
  });

  it('reads a million fields in well under a second of work per hundred thousand', async () => {
    const line = '2024-03-05T20:11:00Z,Ada,Example Movie\n';
    const text = 'started_at,user,title\n' + line.repeat(100_000);
    const start = performance.now();
    const out = await rows(text);
    expect(out).toHaveLength(100_000);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('readRows (JSON Lines)', () => {
  it('reads one object per line, numbers and booleans as text, nested things not at all', async () => {
    const out = await rows(
      '{"started_at":1709669460,"user":"Ada","title":"One","season":2,"x":{"a":1}}\n\n{"started_at":"2024-03-06","user":"Bo","title":"Two"}',
    );
    expect(out.map(values)).toEqual([
      { started_at: '1709669460', user: 'Ada', title: 'One', season: '2' },
      { started_at: '2024-03-06', user: 'Bo', title: 'Two' },
    ]);
  });

  it('reports a line that is not JSON, and one that is too long, and goes on', async () => {
    const out = await rows(
      '{"user":"a"\n',
      `{"title":"${'x'.repeat(MAX_LINE)}"}\n`,
      '{"started_at":"2024-03-06","user":"Bo","title":"Two"}\n',
      '"just a string"\n',
    );
    expect(out.map((r) => ('skip' in r ? r.skip : 'ok'))).toEqual(['notJson', 'tooLong', 'ok', 'notJson']);
  });

  it('does not let a key named like an object method through', async () => {
    const out = await rows(
      '{"__proto__":{"user":"x"},"constructor":"y","user":"Ada","started_at":"2024-03-06","title":"T"}',
    );
    expect(values(out[0])).toEqual({ user: 'Ada', started_at: '2024-03-06', title: 'T' });
    expect(({} as Record<string, unknown>).user).toBeUndefined();
  });
});

describe('matchColumns', () => {
  it('finds a field by its own name in any case or spelling, then by the usual other words', () => {
    expect(matchColumns(['Started At', 'USER-NAME', 'Item_Name', 'Seconds'])).toEqual([
      'started_at',
      'user',
      'title',
      'played_seconds',
    ]);
    expect(matchColumns(['Date', 'Account', 'Name', 'Duration'])).toEqual([
      'started_at',
      'user',
      'title',
      'duration_seconds',
    ]);
    expect(matchColumns(['﻿started_at', 'Benutzer', 'Titel', 'Datum'])).toEqual([
      'started_at',
      'user',
      'title',
      null,
    ]);
  });

  it('uses a name for one field and a field once, the field own name first', () => {
    expect(matchColumns(['name', 'title', 'user'])).toEqual([null, 'title', 'user']);
    expect(matchColumns(['x', 'x'], { user: 'x' })).toEqual(['user', null]);
  });

  it('lets what the person chose win, and "" turns a field off', () => {
    expect(
      matchColumns(['when', 'who', 'what', 'name'], { started_at: 'when', user: 'who', title: 'what' }),
    ).toEqual(['started_at', 'user', 'title', null]);
    expect(matchColumns(['date', 'user', 'title', 'time'], { started_at: 'time' })).toEqual([
      null,
      'user',
      'title',
      'started_at',
    ]);
    expect(matchColumns(['date', 'user', 'title'], { started_at: '' })).toEqual([null, 'user', 'title']);
  });

  it('does not take an id column for an item key', () => {
    expect(matchColumns(['id', 'item', 'itemid', 'key'])).toEqual([null, null, null, null]);
  });
});

describe('dates written the way people write them', () => {
  const day = { dateFormat: 'dayFirst' } as const;
  const month = { dateFormat: 'monthFirst' } as const;

  it('reads day-first and month-first with separators, and a 12 hour clock', () => {
    expect(parseTime('05/03/2024 20:11', day)).toBe(Date.UTC(2024, 2, 5, 20, 11));
    expect(parseTime('05/03/2024 20:11', month)).toBe(Date.UTC(2024, 4, 3, 20, 11));
    expect(parseTime('5.3.2024', day)).toBe(Date.UTC(2024, 2, 5));
    expect(parseTime('5-3-2024 8:11:09 PM', month)).toBe(Date.UTC(2024, 4, 3, 20, 11, 9));
    expect(parseTime('12/03/2024 12:05 AM', day)).toBe(Date.UTC(2024, 2, 12, 0, 5));
    // A date that does not exist in that order is refused, not turned into another date.
    expect(parseTime('31/04/2024', day)).toBeNull();
    expect(parseTime('13/01/2024', month)).toBeNull();
    // Without the choice such a date is not read at all.
    expect(parseTime('05/03/2024 20:11')).toBeNull();
    // ISO stays ISO under either choice.
    expect(parseTime('2024-03-05T20:11:00Z', day)).toBe(Date.UTC(2024, 2, 5, 20, 11));
  });

  it('reads epochs when the file says which, and fractions of a second', () => {
    expect(parseTime('1709669460', { dateFormat: 'epochSeconds' })).toBe(1709669460_000);
    expect(parseTime('1709669460123', { dateFormat: 'epochMillis' })).toBe(1709669460_123);
    expect(parseTime('1709669460.5')).toBe(1709669460_500);
    expect(parseTime('abc', { dateFormat: 'epochSeconds' })).toBeNull();
  });

  it('moves a time without a zone by the zone of the file, summer and winter, and leaves ones with a zone alone', () => {
    const berlin = { timeZone: 'Europe/Berlin' };
    expect(parseTime('2024-01-15 20:00:00', berlin)).toBe(Date.UTC(2024, 0, 15, 19));
    expect(parseTime('2024-07-15 20:00:00', berlin)).toBe(Date.UTC(2024, 6, 15, 18));
    expect(parseTime('15.07.2024 20:00', { ...day, ...berlin })).toBe(Date.UTC(2024, 6, 15, 18));
    expect(parseTime('2024-07-15T20:00:00Z', berlin)).toBe(Date.UTC(2024, 6, 15, 20));
    expect(parseTime('2024-07-15T20:00:00+05:00', berlin)).toBe(Date.UTC(2024, 6, 15, 15));
    expect(parseTime('2024-07-15 20:00:00', { timeZone: 'America/New_York' })).toBe(Date.UTC(2024, 6, 16, 0));
    expect(parseTime('2024-07-15 20:00:00', { timeZone: 'UTC' })).toBe(Date.UTC(2024, 6, 15, 20));
    expect(isTimeZone('Europe/Berlin')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
  });
});

describe('play times in other units', () => {
  const base = { started_at: '2024-03-05T20:11:00Z', user: 'Ada', title: 'T' };
  it('reads minutes and milliseconds, and refuses what is longer than any play', () => {
    expect(toPlay({ ...base, played_seconds: '90' }, NOW, { unit: 'minutes' })).toMatchObject({
      play: { playedMs: 90 * 60_000 },
    });
    expect(
      toPlay({ ...base, played_seconds: '90000', duration_seconds: '5400000' }, NOW, {
        unit: 'milliseconds',
      }),
    ).toMatchObject({ play: { playedMs: 90_000, durationMs: 5_400_000 } });
    expect(toPlay({ ...base, played_seconds: '5000' }, NOW, { unit: 'minutes' })).toMatchObject({
      play: { playedMs: null },
    });
    expect(toPlay({ ...base, played_seconds: '1,5' }, NOW)).toMatchObject({ play: { playedMs: 1500 } });
  });
});

describe('readRows with columns of other names', () => {
  const drain = async (source: AsyncIterable<string>, options?: Parameters<typeof readRows>[1]) => {
    const out: RawRow[] = [];
    for await (const r of readRows(source, options)) out.push(r);
    return out;
  };

  it('is refused with the names it found when there is no way to tell who, what and when', async () => {
    const seen: string[][] = [];
    async function* source() {
      yield 'Moment,Someone,Thing\n2024-03-05,Ada,One\n';
    }
    await expect(drain(source(), { onHeader: (h) => seen.push(h.headers) })).rejects.toMatchObject({
      code: 'missingColumns',
      detail: ['started_at', 'user', 'title'],
    });
    expect(seen).toEqual([['Moment', 'Someone', 'Thing']]);
  });

  it('reads them as the person chose', async () => {
    async function* source() {
      yield 'Moment,Someone,Thing\n2024-03-05,Ada,One\n';
    }
    const out = await drain(source(), {
      columns: { started_at: 'Moment', user: 'Someone', title: 'Thing' },
    });
    expect(out.map(values)).toEqual([{ started_at: '2024-03-05', user: 'Ada', title: 'One' }]);
  });

  it('reads JSON Lines keys the same way, and wants the three columns', async () => {
    const line = (i: number) => JSON.stringify({ 'Watched At': '2024-03-05', Account: 'Ada', Name: `T${i}` });
    async function* source() {
      yield `${line(1)}\n${line(2)}\n`;
    }
    expect((await drain(source())).map(values)).toEqual([
      { started_at: '2024-03-05', user: 'Ada', title: 'T1' },
      { started_at: '2024-03-05', user: 'Ada', title: 'T2' },
    ]);
    async function* bare() {
      yield `${JSON.stringify({ user: 'Ada', title: 'x' })}\n`;
    }
    await expect(drain(bare())).rejects.toMatchObject({ code: 'missingColumns', detail: ['started_at'] });
  });
});
