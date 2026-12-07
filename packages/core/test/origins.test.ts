import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  apartKm,
  countryMainKm,
  countrySpot,
  distanceKm,
  findPairs,
  naturalEarth,
  originOf,
  parseOriginKey,
  placeKey,
  spotOf,
  type PairPlay,
  type PlayPlace,
} from '../src/geo/origins.js';
import { COUNTRY_CENTRES } from '../src/geo/countries.generated.js';

const play = (over: Partial<PlayPlace> = {}): PlayPlace => ({
  geoKind: 'public',
  hosting: false,
  country: null,
  region: null,
  city: null,
  lat: null,
  lon: null,
  accuracyKm: null,
  ...over,
});

describe('originOf', () => {
  it('puts addresses that are no place into classes, never on a map', () => {
    expect(originOf(play({ geoKind: 'private' })).key).toBe('home');
    expect(originOf(play({ geoKind: 'loopback' })).key).toBe('home');
    expect(originOf(play({ geoKind: 'cgnat', country: 'PT' })).key).toBe('cgnat');
    expect(originOf(play({ geoKind: null })).key).toBe('unrecorded');
    expect(originOf(play({ geoKind: 'unknown' })).key).toBe('unrecorded');
    expect(originOf(play({ geoKind: 'reserved' })).key).toBe('unrecorded');
    // Outside, but no database said where: that is a finding of its own, not "unknown".
    expect(originOf(play({ geoKind: 'public' })).key).toBe('outside');
  });

  it('calls a hosting network a class even when the database named a country', () => {
    const o = originOf(play({ country: 'NL', city: 'Amsterdam', hosting: true }));
    expect(o).toMatchObject({ kind: 'class', class: 'hosting' });
    // A numeric flag from the database counts the same.
    expect(originOf(play({ country: 'NL', hosting: 1 })).key).toBe('hosting');
  });

  it('names the place as finely as the stored play says, and no finer', () => {
    expect(originOf(play({ country: 'PT' }))).toMatchObject({ kind: 'place', level: 'country' });
    expect(originOf(play({ country: 'PT', region: 'Lisbon' }))).toMatchObject({ level: 'region' });
    expect(originOf(play({ country: 'PT', region: 'Lisbon', city: 'Lisbon' }))).toMatchObject({
      level: 'city',
    });
    // A documentation-range address gets a place from an invented database: the kind is "reserved", the country counts.
    expect(originOf(play({ geoKind: 'reserved', country: 'DE' })).key).toBe(placeKey('DE', null, null));
  });

  it('ignores a country code that is not one', () => {
    expect(originOf(play({ country: 'portugal' })).key).toBe('outside');
    expect(originOf(play({ country: 'pt' })).key).toBe('outside');
  });
});

describe('place keys', () => {
  it('round-trip, also for names with separators', () => {
    for (const [c, r, t] of [
      ['PT', null, null],
      ['PT', 'Lisbon', 'Lisbon'],
      ['US', 'New York', 'New York'],
      ['DE', 'A|B', 'C:D/E %41'],
      ['DE', null, 'Bremen'],
    ] as const) {
      const key = placeKey(c, r, t);
      expect(parseOriginKey(key)).toMatchObject({ kind: 'place', country: c, region: r, city: t, key });
    }
  });

  it('accepts the classes and nothing a request could make up', () => {
    expect(parseOriginKey('hosting')).toMatchObject({ kind: 'class', class: 'hosting' });
    for (const bad of [
      '',
      'at:',
      'at:pt||',
      'at:PT|',
      'at:PT|a|b|c',
      'at:PT|%E0%A4%A||',
      'at:PTT||',
      'at:PT|%41|',
      'Home',
      "at:PT||'; drop table",
      `at:PT|${'a'.repeat(300)}|`,
      `at:${'PT|'.repeat(300)}`,
    ])
      expect(parseOriginKey(bad), bad).toBeNull();
  });
});

describe('geometry', () => {
  it('measures distances', () => {
    expect(distanceKm(0, 0, 0, 0)).toBe(0);
    expect(Math.round(distanceKm(38.72, -9.14, 52.52, 13.4))).toBeGreaterThan(2200);
    expect(Math.round(distanceKm(0, 0, 0, 180))).toBe(20015);
  });

  it('projects the origin to the origin and keeps north up and east right', () => {
    expect(naturalEarth(0, 0)).toEqual({ x: 0, y: 0 });
    expect(naturalEarth(50, 0).y).toBeGreaterThan(naturalEarth(10, 0).y);
    expect(naturalEarth(0, 90).x).toBeGreaterThan(0);
    // Meridians come closer towards the pole, but never cross.
    expect(naturalEarth(80, 90).x).toBeLessThan(naturalEarth(0, 90).x);
    expect(naturalEarth(80, 90).x).toBeGreaterThan(0);
  });

  it('gives a point the radius the database claimed, and a country its reach', () => {
    expect(spotOf({ country: 'PT', lat: 38.72, lon: -9.14, accuracyKm: 20 }, 'city')).toEqual({
      lat: 38.72,
      lon: -9.14,
      radiusKm: 20,
    });
    // A kept point without an accuracy counts as the widest the lookup trusts.
    expect(spotOf({ country: 'PT', lat: 38.72, lon: -9.14, accuracyKm: null }, 'city')?.radiusKm).toBe(250);
    // Coordinates that cannot be real are not used: the country stands in.
    expect(spotOf({ country: 'PT', lat: 95, lon: 0, accuracyKm: 5 }, 'city')).toEqual(countrySpot('PT'));
    expect(spotOf({ country: 'PT', lat: Number.NaN, lon: 0, accuracyKm: 5 }, 'city')).toEqual(
      countrySpot('PT'),
    );
    // A country-level play never borrows a point it was not given.
    expect(spotOf({ country: 'PT', lat: 38.72, lon: -9.14, accuracyKm: 20 }, 'country')).toEqual(
      countrySpot('PT'),
    );
    expect(spotOf({ country: 'ZZ', lat: null, lon: null, accuracyKm: null }, 'country')).toBeNull();
  });

  it('says how far apart at least, never more than the data supports', () => {
    const lisbon = { lat: 38.72, lon: -9.14, radiusKm: 20 };
    const berlin = { lat: 52.52, lon: 13.4, radiusKm: 20 };
    const porto = { lat: 41.15, lon: -8.61, radiusKm: 20 };
    expect(apartKm(lisbon, berlin)).toBeGreaterThan(2000);
    expect(apartKm(lisbon, porto)).toBeLessThan(300);
    // Two places whose circles overlap are 0 km apart, not a negative distance.
    expect(apartKm(lisbon, { ...lisbon, lat: 38.8 })).toBe(0);
    // A whole country is doubt about its width: Germany and Poland may share a border town.
    expect(apartKm(countrySpot('DE')!, countrySpot('PL')!)).toBeLessThan(500);
    expect(apartKm(countrySpot('PT')!, countrySpot('JP')!)).toBeGreaterThan(6000);
  });
});

describe('a country covers all of its land', () => {
  // Far-flung pieces and awkward shapes: the reach must hold every one of these, or a distance to a country
  // would be larger than the truth and a pair that is no pair would be called one.
  const CITIES: Array<[string, string, number, number]> = [
    ['MY', 'Kuala Lumpur', 3.14, 101.69],
    ['MY', 'Kuching', 1.55, 110.35],
    ['SG', 'Singapore', 1.35, 103.82],
    ['ID', 'Medan', 3.59, 98.67],
    ['ID', 'Jayapura', -2.53, 140.72],
    ['ID', 'Banda Aceh', 5.55, 95.32],
    ['NZ', 'Auckland', -36.85, 174.76],
    ['NZ', 'Invercargill', -46.41, 168.35],
    ['PT', 'Funchal', 32.65, -16.91],
    ['PT', 'Ponta Delgada', 37.74, -25.67],
    ['ES', 'Las Palmas', 28.12, -15.43],
    ['ES', 'Madrid', 40.42, -3.7],
    ['US', 'Anchorage', 61.22, -149.9],
    ['US', 'Honolulu', 21.31, -157.86],
    ['US', 'Miami', 25.76, -80.19],
    ['DK', 'Ronne (Bornholm)', 55.1, 14.7],
    ['DK', 'Copenhagen', 55.68, 12.57],
    ['JP', 'Naha', 26.21, 127.68],
    ['JP', 'Sapporo', 43.06, 141.35],
    ['FR', 'Saint-Denis (Reunion)', -20.88, 55.45],
    ['CL', 'Easter Island', -27.15, -109.43],
  ];
  it.each(CITIES)('%s: %s lies within its reach', (country, _name, lat, lon) => {
    const c = COUNTRY_CENTRES[country]!;
    expect(c).toBeDefined();
    expect(distanceKm(c[0], c[1], lat, lon)).toBeLessThanOrEqual(c[2]);
  });

  it('keeps the zoom to the mainland: overseas parts widen the reach, not the size of the country on the map', () => {
    expect(countryMainKm('FR')).toBeLessThan(900);
    expect(COUNTRY_CENTRES.FR![2]).toBeGreaterThan(5000);
    expect(countryMainKm('ZZ')).toBe(0);
    for (const [code, c] of Object.entries(COUNTRY_CENTRES)) expect(c[2], code).toBeGreaterThanOrEqual(c[3]);
  });

  it('keeps Malaysia without a town away from Singapore: a Johor town is a few kilometres from it', () => {
    const my = { key: placeKey('MY', null, null), spot: countrySpot('MY')! };
    const sg = {
      key: placeKey('SG', 'Singapore', 'Singapore'),
      spot: { lat: 1.35, lon: 103.82, radiusKm: 20 },
    };
    expect(apartKm(my.spot, sg.spot)).toBe(0);
    expect(findPairs([at(1, my, 0, 60), at(1, sg, 0, 60)]).total).toBe(0);
  });
});

const T0 = Date.UTC(2026, 5, 15, 20, 0, 0);
const MIN = 60_000;
const LIS = { key: placeKey('PT', 'Lisbon', 'Lisbon'), spot: { lat: 38.72, lon: -9.14, radiusKm: 20 } };
const BER = { key: placeKey('DE', 'Berlin', 'Berlin'), spot: { lat: 52.52, lon: 13.4, radiusKm: 20 } };
const OPO = { key: placeKey('PT', 'Porto', 'Porto'), spot: { lat: 41.15, lon: -8.61, radiusKm: 20 } };
const at = (
  person: number,
  where: { key: string; spot: PairPlay['spot'] },
  startMin: number,
  endMin: number,
): PairPlay => ({
  person,
  start: T0 + startMin * MIN,
  end: T0 + endMin * MIN,
  ...where,
});

describe('findPairs', () => {
  it('finds one person with a stream open in two far-apart places at once', () => {
    const { pairs, total } = findPairs([at(1, LIS, 0, 60), at(1, BER, 30, 90)]);
    expect(total).toBe(1);
    expect(pairs[0]).toMatchObject({ person: 1, overlapMs: 30 * MIN, at: T0 + 30 * MIN, overlaps: 1 });
    expect(pairs[0]!.apartKm).toBeGreaterThan(2000);
    expect([pairs[0]!.a, pairs[0]!.b].sort()).toEqual([BER.key, LIS.key].sort());
  });

  it('finds nothing for different people, or the same place', () => {
    expect(findPairs([at(1, LIS, 0, 60), at(2, BER, 0, 60)]).total).toBe(0);
    expect(findPairs([at(1, LIS, 0, 60), at(1, LIS, 10, 70)]).total).toBe(0);
  });

  it('finds nothing for someone who really did fly: the streams do not overlap', () => {
    expect(findPairs([at(1, LIS, 0, 60), at(1, BER, 61, 120)]).total).toBe(0);
    // One ends exactly as the other starts: no overlap at all.
    expect(findPairs([at(1, LIS, 0, 60), at(1, BER, 60, 120)]).total).toBe(0);
  });

  it('ignores a few minutes of overlap: a stream ending as another starts, or a clock slightly off', () => {
    expect(findPairs([at(1, LIS, 0, 60), at(1, BER, 57, 120)]).total).toBe(0);
    expect(findPairs([at(1, LIS, 0, 60), at(1, BER, 55, 120)]).total).toBe(1);
  });

  it('ignores places that are not far apart, or not known to be', () => {
    expect(findPairs([at(1, LIS, 0, 60), at(1, OPO, 0, 60)]).total).toBe(0);
    // Two whole countries next to each other may be one border town apart.
    const de = { key: placeKey('DE', null, null), spot: countrySpot('DE')! };
    const pl = { key: placeKey('PL', null, null), spot: countrySpot('PL')! };
    expect(findPairs([at(1, de, 0, 60), at(1, pl, 0, 60)]).total).toBe(0);
    // A vague point (wide doubt) is not far from anything near it.
    const vague = { key: placeKey('PT', 'Lisbon', null), spot: { lat: 38.72, lon: -9.14, radiusKm: 250 } };
    expect(findPairs([at(1, vague, 0, 60), at(1, OPO, 0, 60)]).total).toBe(0);
  });

  it('uses countries when that is all that is known, with their reach as doubt', () => {
    const pt = { key: placeKey('PT', null, null), spot: countrySpot('PT')! };
    const jp = { key: placeKey('JP', null, null), spot: countrySpot('JP')! };
    expect(findPairs([at(1, pt, 0, 60), at(1, jp, 0, 60)]).total).toBe(1);
  });

  it('skips plays whose time makes no sense, and keeps going', () => {
    const bad: PairPlay[] = [
      { ...at(1, LIS, 0, 60), end: Number.NaN },
      { ...at(1, BER, 0, 60), start: Number.NaN },
      { ...at(1, BER, 30, 90), end: T0 + 30 * MIN - 1 }, // ends before it starts: clock skew
      at(1, LIS, 0, 60),
      at(1, BER, 10, 70),
    ];
    expect(findPairs(bad).total).toBe(1);
  });

  it('counts one row per person and pair of places, with the longest overlap, and sorts by distance', () => {
    const tokyo = { key: placeKey('JP', 'Tokyo', 'Tokyo'), spot: { lat: 35.68, lon: 139.7, radiusKm: 20 } };
    const { pairs, total } = findPairs([
      at(1, LIS, 0, 600),
      at(1, BER, 10, 30),
      at(1, BER, 100, 400),
      at(2, LIS, 0, 60),
      at(2, tokyo, 0, 60),
    ]);
    expect(total).toBe(2);
    expect(pairs[0]!.person).toBe(2); // Lisbon and Tokyo are further apart than Lisbon and Berlin
    const one = pairs.find((p) => p.person === 1)!;
    expect(one.overlapMs).toBe(300 * MIN);
    expect(one.at).toBe(T0 + 100 * MIN);
    expect(one.overlaps).toBe(2);
  });

  it('cuts the answer and still says how many there are', () => {
    const plays: PairPlay[] = [];
    for (let p = 1; p <= 40; p++) plays.push(at(p, LIS, 0, 60), at(p, BER, 0, 60));
    const { pairs, total } = findPairs(plays);
    expect(total).toBe(40);
    expect(pairs).toHaveLength(30);
  });

  it('stops fast and says so when tens of thousands of streams are open at once', () => {
    const plays: PairPlay[] = [];
    for (let i = 0; i < 50_000; i++) plays.push(at(1, i % 2 ? LIS : BER, 0, 600 + i));
    const started = Date.now();
    const out = findPairs(plays);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(out.partial).toBe(true);
    // The person's search was cut off: they do not count as looked at.
    expect(out.unfinished).toBe(1);
    // What was looked at is still reported: the first plays overlap, so the pair is found.
    expect(out.total).toBe(1);
  });

  it('stops collecting pairs at a cap and says so', () => {
    const plays: PairPlay[] = [];
    for (let p = 1; p <= 5; p++) plays.push(at(p, LIS, 0, 60), at(p, BER, 0, 60));
    const out = findPairs(plays, { maxFound: 3 });
    expect(out.total).toBe(3);
    expect(out.partial).toBe(true);
    expect(out.unfinished).toBe(0);
  });

  it('says nothing is cut when nothing was', () => {
    expect(findPairs([at(1, LIS, 0, 60), at(1, BER, 30, 90)]).partial).toBe(false);
    expect(findPairs([]).partial).toBe(false);
  });

  it('copes with many streams at once without comparing them forever', () => {
    const plays: PairPlay[] = [];
    for (let i = 0; i < 3000; i++) plays.push(at(1, i % 2 ? LIS : BER, 0, 600 + i));
    const started = Date.now();
    expect(findPairs(plays).total).toBe(1);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('the bundled map', () => {
  const world = JSON.parse(
    readFileSync(new URL('../../../apps/web/src/assets/world.json', import.meta.url), 'utf8'),
  ) as { k: number; x0: number; y0: number; countries: Record<string, string> };

  it('draws the same countries the server knows the centres of', () => {
    expect(Object.keys(world.countries).sort()).toEqual(Object.keys(COUNTRY_CENTRES).sort());
  });

  it('is small enough to ship (150 KB gzipped at most)', () => {
    expect(gzipSync(JSON.stringify(world)).length).toBeLessThan(150 * 1024);
  });

  it('puts each centre inside its own outline: the projection here is the one the map was drawn with', () => {
    for (const code of ['PT', 'DE', 'JP', 'BR', 'AU', 'US']) {
      const [lat, lon] = COUNTRY_CENTRES[code]!;
      const p = naturalEarth(lat, lon);
      const x = (p.x - world.x0) * world.k;
      const y = (world.y0 - p.y) * world.k;
      // Walk every piece: "M x y l" then relative steps.
      const xs: number[] = [];
      const ys: number[] = [];
      for (const piece of world.countries[code]!.split('z')) {
        if (!piece) continue;
        const [start, steps = ''] = piece.slice(1).split('l');
        let [cx, cy] = start!.split(' ').map(Number) as [number, number];
        xs.push(cx);
        ys.push(cy);
        const nums = steps.replace(/-/g, ' -').trim().split(' ').map(Number);
        for (let i = 0; i + 1 < nums.length; i += 2) {
          cx += nums[i]!;
          cy += nums[i + 1]!;
          xs.push(cx);
          ys.push(cy);
        }
      }
      expect(x, code).toBeGreaterThanOrEqual(Math.min(...xs));
      expect(x, code).toBeLessThanOrEqual(Math.max(...xs));
      expect(y, code).toBeGreaterThanOrEqual(Math.min(...ys));
      expect(y, code).toBeLessThanOrEqual(Math.max(...ys));
    }
  });
});
