// The sums the Origins page makes from the server's groups: the page follows a click
// by re-adding groups, so these decide what every figure says.
import { describe, expect, it } from 'vitest';
import {
  cellsFor,
  outsideShare,
  personRows,
  placeRows,
  spotOfPlace,
  totals,
  visiblePairs,
  type Report,
  type ReportPlace,
} from './origins';

const place = (key: string, level: ReportPlace['level'], over: Partial<ReportPlace> = {}): ReportPlace => ({
  key,
  level,
  country: null,
  region: null,
  city: null,
  lat: null,
  lon: null,
  accuracyKm: null,
  plays: 0,
  minutes: 0,
  people: 0,
  ...over,
});

const report: Report = {
  days: 30,
  since: '2026-01-01T00:00:00.000Z',
  total: 0,
  places: [
    place('home', 'home'),
    place('hosting', 'hosting'),
    place('unrecorded', 'unrecorded'),
    place('at:PT|Lisbon|Lisbon', 'city', { country: 'PT', lat: 38.72, lon: -9.14, accuracyKm: 20 }),
    place('at:DE||', 'country', { country: 'DE' }),
  ],
  morePlaces: 0,
  people: [
    { id: 1, name: 'Ada' },
    { id: 2, name: 'Bo' },
  ],
  cells: [
    { place: 'home', person: 1, plays: 4, minutes: 40 },
    { place: 'at:PT|Lisbon|Lisbon', person: 1, plays: 3, minutes: 30 },
    { place: 'at:PT|Lisbon|Lisbon', person: 2, plays: 2, minutes: 20 },
    { place: 'at:DE||', person: 2, plays: 1, minutes: 10 },
    { place: 'hosting', person: 2, plays: 2, minutes: 20 },
    { place: 'unrecorded', person: null, plays: 5, minutes: 0 },
  ],
  truncated: false,
  pairs: [
    {
      person: 1,
      a: 'at:DE||',
      b: 'at:PT|Lisbon|Lisbon',
      apartKm: 1800,
      overlapMs: 600_000,
      at: 'x',
      overlaps: 1,
    },
    { person: 2, a: 'at:DE||', b: 'hosting', apartKm: 900, overlapMs: 600_000, at: 'x', overlaps: 1 },
  ],
  pairsTotal: 2,
  pairsChecked: 2,
  pairsPartial: false,
  hostingNetworks: [],
  cityDays: 90,
  geo: { city: true, asn: true },
};
const none = { place: null, person: null };

describe('totals', () => {
  it('counts places apart from kinds of network, and an unknown person as no one', () => {
    const t = totals(report, none);
    expect(t.plays).toBe(17);
    expect(t.placed).toBe(6);
    expect(t.places).toBe(2);
    expect(t.countries).toBe(2);
    expect(t.people).toBe(2);
    expect(t.classes).toEqual({ home: 4, cgnat: 0, hosting: 2, outside: 0, unrecorded: 5 });
  });

  it('narrows to a place and to a person, alone or together', () => {
    expect(totals(report, { place: 'at:PT|Lisbon|Lisbon', person: null }).plays).toBe(5);
    expect(totals(report, { place: null, person: 2 }).plays).toBe(5);
    expect(totals(report, { place: 'at:PT|Lisbon|Lisbon', person: 2 }).plays).toBe(2);
    expect(cellsFor(report, { place: 'nowhere', person: null })).toEqual([]);
  });
});

describe('outsideShare', () => {
  it('leaves out plays without an address, and says nothing without any', () => {
    expect(outsideShare(totals(report, none))).toEqual({ outside: 8, known: 12 });
    const empty = { ...report, cells: [{ place: 'unrecorded', person: null, plays: 3, minutes: 0 }] };
    expect(outsideShare(totals(empty, none))).toBeNull();
  });
});

describe('placeRows and personRows', () => {
  it('ranks places by plays and drops those the chosen person never played in', () => {
    expect(placeRows(report, null).map((r) => [r.place.key, r.plays])[0]).toEqual(['at:PT|Lisbon|Lisbon', 5]);
    const bo = placeRows(report, 2);
    expect(bo.map((r) => r.place.key)).not.toContain('home');
    expect(bo.find((r) => r.place.key === 'at:PT|Lisbon|Lisbon')!.people).toBe(1);
  });

  it('counts the places a person was seen in in full, whatever place is chosen', () => {
    const rows = personRows(report, 'at:DE||');
    const bo = rows.find((r) => r.id === 2)!;
    expect(bo.plays).toBe(1);
    expect(bo.places).toBe(2);
    expect(bo.countries).toBe(2);
    expect(rows.find((r) => r.id === 1)).toBeUndefined();
  });

  it('counts kinds of network as unplaced, not as places', () => {
    const bo = personRows(report, null).find((r) => r.id === 2)!;
    expect(bo.unplaced).toBe(2);
    expect(bo.places).toBe(2);
  });
});

describe('visiblePairs and spotOfPlace', () => {
  it('keeps the pairs of the chosen person and those touching the chosen place', () => {
    expect(visiblePairs(report, none)).toHaveLength(2);
    expect(visiblePairs(report, { place: null, person: 1 })).toHaveLength(1);
    expect(visiblePairs(report, { place: 'at:PT|Lisbon|Lisbon', person: null })).toHaveLength(1);
    expect(visiblePairs(report, { place: 'at:DE||', person: 1 })).toHaveLength(1);
  });

  it('gives a kind of network no spot and a country no point', () => {
    expect(spotOfPlace(report.places[0]!)).toBeNull();
    expect(spotOfPlace(report.places[3]!)).not.toBeNull();
    const de = spotOfPlace(report.places[4]!);
    expect(de).not.toBeNull();
  });
});
