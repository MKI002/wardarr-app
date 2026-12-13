import { describe, expect, it } from 'vitest';
import { alpha, boundsOf, circleRing, greatCircle, groupPoints, mix } from './globe';

describe('groupPoints', () => {
  it('lets small places near a busy one join it, and keeps far ones apart', () => {
    const groups = groupPoints(
      [
        { key: 'small', x: 105, y: 100, plays: 2 },
        { key: 'big', x: 100, y: 100, plays: 20 },
        { key: 'far', x: 300, y: 100, plays: 5 },
      ],
      40,
    );
    expect(groups.map((g) => [g.key, g.members.map((m) => m.key)])).toEqual([
      ['big', ['big', 'small']],
      ['far', ['far']],
    ]);
  });
  it('never groups a point it could not place on the screen', () => {
    const groups = groupPoints(
      [
        { key: 'a', x: NaN, y: NaN, plays: 3 },
        { key: 'b', x: NaN, y: NaN, plays: 2 },
      ],
      40,
    );
    expect(groups).toHaveLength(2);
  });
});

describe('greatCircle', () => {
  it('starts and ends at the two places and bends towards the pole on long east-west lines', () => {
    const line = greatCircle([-74, 40.7], [13.4, 52.5]);
    expect(line[0]).toEqual([-74, 40.7]);
    expect(line.at(-1)![0]).toBeCloseTo(13.4, 3);
    expect(line.at(-1)![1]).toBeCloseTo(52.5, 3);
    expect(Math.max(...line.map((p) => p[1]))).toBeGreaterThan(52.5);
  });
  it('stays continuous across the date line', () => {
    const line = greatCircle([170, 0], [-170, 0]);
    for (let i = 1; i < line.length; i++) expect(Math.abs(line[i]![0] - line[i - 1]![0])).toBeLessThan(5);
  });
  it('is a single step for one place', () => {
    expect(greatCircle([1, 2], [1, 2])).toEqual([
      [1, 2],
      [1, 2],
    ]);
  });
});

describe('circleRing', () => {
  it('is closed and about the asked distance from the centre', () => {
    const ring = circleRing([9.18, 48.78], 50);
    expect(ring[0]![0]).toBeCloseTo(ring.at(-1)![0], 9);
    // 50 km north is about 0.45° of latitude.
    expect(Math.max(...ring.map((p) => p[1])) - 48.78).toBeCloseTo(0.45, 1);
  });
});

describe('boundsOf', () => {
  it('spans the points, or is null without any', () => {
    expect(
      boundsOf([
        [9, 48],
        [7, 51],
      ]),
    ).toEqual([
      [7, 48],
      [9, 51],
    ]);
    expect(boundsOf([])).toBeNull();
  });
});

describe('colours', () => {
  it('mixes hex tokens and adds transparency', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix('#fff', '#000', 0)).toBe('#ffffff');
    expect(alpha('#9d8cff', 0.5)).toBe('rgba(157, 140, 255, 0.5)');
    expect(mix('var(--x)', '#000', 0.5)).toBe('var(--x)');
  });
});
