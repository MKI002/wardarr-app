import { describe, expect, it } from 'vitest';
import {
  normalizeEmail,
  normalizeName,
  pairKey,
  suggest,
  tierOf,
  type Candidate,
  type Facts,
} from '../src/people/index.js';

let n = 0;
const media = (instanceId: string, account: string, over: Partial<Candidate> = {}): Candidate => ({
  key: `media:${instanceId}:${account}`,
  kind: 'media',
  instanceId,
  account,
  person: `p${++n}`,
  ...over,
});
const seerr = (id: number, name: string, aliases: string[]): Candidate => ({
  key: `seerr:s:${id}`,
  kind: 'seerr',
  instanceId: 's',
  account: name,
  person: `seerr:${id}`,
  aliases,
});
const facts = (over: Partial<Facts> = {}): Facts => ({
  devices: [],
  addresses: [],
  apart: new Set(),
  ...over,
});

describe('names', () => {
  it('ignores case, accents, width, spaces and punctuation', () => {
    expect(normalizeName('José_M.')).toBe('josem');
    expect(normalizeName('jose m')).toBe('josem');
    expect(normalizeName('ＡＮＮＡ')).toBe('anna');
    expect(normalizeName('Strauß')).toBe('strauss');
    expect(normalizeName('Zoë')).toBe('zoe');
  });
  it('treats a composed and a decomposed accent as the same name', () => {
    expect(normalizeName('Rémi')).toBe(normalizeName('Rémi'));
  });
  it('keeps names in other scripts apart from each other', () => {
    expect(normalizeName('田中')).not.toBe(normalizeName('山田'));
    expect(normalizeName('Дима')).toBe('дима');
  });
  it('reads an email only when it is one', () => {
    expect(normalizeEmail(' Anna@Example.COM ')).toBe('anna@example.com');
    expect(normalizeEmail('anna')).toBeNull();
    expect(normalizeEmail('a b@example.com')).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });
});

describe('what a name alone can say', () => {
  it('suggests the same name on two servers only as a possibility', () => {
    const [s, ...rest] = suggest([media('plex', 'Annika'), media('jf', 'annika')], facts());
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ tier: 'possible', score: 30 });
    expect(s!.evidence).toHaveLength(1);
  });
  it('says nothing for one-letter, tiny and generic names', () => {
    const cs = [
      media('plex', 'A'),
      media('jf', 'a'),
      media('plex', 'Al'),
      media('jf', 'al'),
      media('plex', 'Admin'),
      media('jf', 'admin'),
      media('plex', '42'),
      media('jf', '42'),
    ];
    expect(suggest(cs, facts())).toEqual([]);
  });
  it('lets a two-character name in a wide script count', () => {
    expect(suggest([media('plex', '田中'), media('jf', '田中')], facts())).toHaveLength(1);
  });
  it('does not pair two accounts of one server, even with the same name after folding', () => {
    expect(suggest([media('plex', 'Anna'), media('plex', 'anna.')], facts())).toEqual([]);
  });
  it('never pairs accounts of one person with each other', () => {
    const a = media('plex', 'Annika');
    const b = media('jf', 'annika', { person: a.person });
    expect(suggest([a, b], facts())).toEqual([]);
  });
  it('still lists two people with the same name as a possibility, never a strong one, with nothing else behind it', () => {
    // Two different people called Alex on two servers: it is suggested, and that is all it can be.
    const out = suggest([media('plex', 'Alex'), media('jf', 'alex')], facts());
    expect(out.every((s) => s.tier === 'possible')).toBe(true);
  });
});

describe('evidence that adds up', () => {
  it('rates an email that matches as likely, and an email with the name as strong', () => {
    const a = media('plex', 'someone@example.com');
    const b = media('jf', 'Someone@Example.com');
    expect(suggest([a, b], facts())[0]).toMatchObject({ tier: 'strong' });
    const c = media('plex', 'Pat', { email: 'pat@example.com' });
    const d = media('jf', 'Patricia', { email: 'PAT@example.com' });
    expect(suggest([c, d], facts())[0]).toMatchObject({ tier: 'likely', score: 60 });
  });
  it('counts a name and a device that only these two used as likely', () => {
    const a = media('plex', 'Annika');
    const b = media('jf', 'annika');
    const f = facts({
      devices: [
        { account: a.key, device: 'id:phone-1' },
        { account: b.key, device: 'id:phone-1' },
      ],
    });
    expect(suggest([a, b], f)[0]).toMatchObject({ tier: 'likely', score: 55 });
  });
  it('adds an address to name and device for a strong suggestion only with a public one', () => {
    const a = media('plex', 'Annika');
    const b = media('jf', 'annika');
    const base = [
      { account: a.key, device: 'id:phone-1' },
      { account: b.key, device: 'id:phone-1' },
    ];
    const pub = facts({
      devices: base,
      addresses: [
        { account: a.key, address: '203.0.113.7' },
        { account: b.key, address: '203.0.113.7' },
      ],
    });
    expect(suggest([a, b], pub)[0]).toMatchObject({ score: 70, tier: 'likely' });
    const lan = facts({
      devices: base,
      addresses: [
        { account: a.key, address: '192.168.1.20' }, // privacy-allow
        { account: b.key, address: '192.168.1.20' }, // privacy-allow
      ],
    });
    expect(suggest([a, b], lan)[0]).toMatchObject({ score: 55 });
  });
  it('uses a Seerr user that lists both names, and counts it once however many pairs show it', () => {
    const a = media('plex', 'annika_p');
    const b = media('jf', 'annika_j');
    const s = seerr(1, 'Annika', ['annika_p', 'annika_j']);
    const out = suggest([a, b, s], facts());
    const pair = out.find((x) => x.pairs.some((p) => p.includes(a.key) && p.includes(b.key)));
    expect(pair).toMatchObject({ tier: 'likely', score: 55 });
    // The Seerr user is also suggested against each account it names.
    expect(out.filter((x) => x.left === s.person || x.right === s.person)).toHaveLength(2);
  });
  it('ignores a Seerr name that fits accounts on several servers: it does not say which one is theirs', () => {
    const out = suggest([media('plex', 'ole'), media('jf', 'ole'), seerr(2, 'Ole', ['ole'])], facts());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ tier: 'possible', score: 30 });
    expect(out[0]!.evidence.some((e) => e.kind === 'seerr')).toBe(false);
  });
  it('does not let one shared name count as a Seerr link between two accounts', () => {
    const a = media('plex', 'annika');
    const b = media('jf', 'annika');
    const s = seerr(1, 'Annika', ['annika']);
    const pair = suggest([a, b, s], facts()).find((x) =>
      x.pairs.some((p) => p.includes(a.key) && p.includes(b.key)),
    );
    expect(pair).toMatchObject({ tier: 'possible', score: 30 });
  });
});

describe('a shared household', () => {
  it('ignores a device that three people used, and says so', () => {
    const a = media('plex', 'Annika');
    const b = media('jf', 'annika');
    const c = media('plex', 'Child');
    const f = facts({
      devices: [a, b, c].map((x) => ({ account: x.key, device: 'id:living-room-tv' })),
    });
    const s = suggest([a, b, c], f);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ tier: 'possible', score: 30 });
    expect(
      s[0]!.evidence.some((e) => e.kind === 'device' && e.ignored === 'sharedDevice' && e.weight === 0),
    ).toBe(true);
  });
  it('ignores a device that was named and not identified', () => {
    const a = media('plex', 'Annika');
    const b = media('jf', 'annika');
    const f = facts({
      devices: [a, b].map((x) => ({ account: x.key, device: 'name:living room tv|app' })),
    });
    expect(suggest([a, b], f)[0]!.evidence.map((e) => e.kind)).toEqual(['name']);
  });
  it('ignores an address that four people played from', () => {
    const cs = ['a', 'b', 'c', 'd'].map((x, i) => media(`s${i}`, `name${x}`));
    const f = facts({ addresses: cs.map((c) => ({ account: c.key, address: '198.51.100.9' })) });
    expect(suggest(cs, f)).toEqual([]);
  });
  it('ignores carrier-grade and IPv6 local addresses', () => {
    const a = media('plex', 'Annika');
    const b = media('jf', 'Annika');
    const addresses = ['100.100.1.1', 'fd12:3456::1', '10.0.0.5', '127.0.0.1']; // privacy-allow
    for (const address of addresses) {
      const f = facts({
        addresses: [a, b].map((x) => ({ account: x.key, address })),
      });
      expect(suggest([a, b], f)[0]!.score).toBe(30);
    }
  });
  it('does not take the same device on the same server for evidence: that is a household', () => {
    const a = media('plex', 'Mum');
    const b = media('plex', 'Dad');
    const f = facts({ devices: [a, b].map((x) => ({ account: x.key, device: 'id:tv' })) });
    expect(suggest([a, b], f)).toEqual([]);
  });
});

describe('what a person said', () => {
  it('stops suggesting a pair marked as not the same person', () => {
    const a = media('plex', 'Annika');
    const b = media('jf', 'annika');
    expect(suggest([a, b], facts({ apart: new Set([pairKey(b.key, a.key)]) }))).toEqual([]);
  });
  it('does not repeat the pair marked apart because another account of theirs matches', () => {
    const a = media('plex', 'Annika');
    const b = media('jf', 'annika');
    const c = media('emby', 'Annika');
    const out = suggest([a, b, c], facts({ apart: new Set([pairKey(a.key, b.key)]) }));
    // a-c and b-c still match by name, a-b does not.
    expect(out.every((s) => !s.pairs.some((p) => p.includes(a.key) && p.includes(b.key)))).toBe(true);
    expect(out.length).toBe(2);
  });
});

describe('tiers and order', () => {
  it('has fixed edges', () => {
    expect(tierOf(24)).toBeNull();
    expect(tierOf(25)).toBe('possible');
    expect(tierOf(55)).toBe('likely');
    expect(tierOf(85)).toBe('strong');
  });
  it('lists the strongest first and is stable', () => {
    const a = media('plex', 'x@example.com');
    const b = media('jf', 'x@example.com');
    const c = media('plex', 'Bernadette');
    const d = media('jf', 'bernadette');
    const out = suggest([c, d, a, b], facts());
    expect(out.map((s) => s.tier)).toEqual(['strong', 'possible']);
    expect(suggest([a, b, c, d], facts()).map((s) => s.key)).toEqual(out.map((s) => s.key));
  });
  it('stays quick with a few thousand accounts and no shared names', () => {
    const cs = Array.from({ length: 3000 }, (_, i) => media(`s${i % 5}`, `person-number-${i}`));
    const t = Date.now();
    expect(suggest(cs, facts())).toEqual([]);
    expect(Date.now() - t).toBeLessThan(1500);
  });
});
