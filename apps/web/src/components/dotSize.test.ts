import { describe, expect, it } from 'vitest';
import { dotSize } from './charts';

describe('dotSize', () => {
  it('draws a ring for no plays and never a speck for one', () => {
    expect(dotSize(0, 40)).toBe(6);
    expect(dotSize(1, 400)).toBe(8);
  });
  it('makes the area follow the count: four times the plays, twice the width', () => {
    expect(dotSize(40, 40)).toBe(26);
    expect(dotSize(10, 40)).toBe(13);
    expect(dotSize(40, 40) / dotSize(10, 40)).toBeCloseTo(2, 5);
  });
});
