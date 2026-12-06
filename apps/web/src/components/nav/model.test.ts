import { describe, expect, it } from 'vitest';
import { hubLabelKey, hubsFor, phoneHubs } from './model';

describe('places', () => {
  it('names a place with one visible page after that page', () => {
    // A stack without Seerr: Discover only holds the calendar.
    const hubs = hubsFor(['calendar', 'library', 'settings']);
    expect(hubs.map((h) => h.id)).toEqual(['calendar', 'library']);
    expect(hubs.map((h) => h.place)).toEqual(['discover', 'library']);
    expect(hubLabelKey('calendar')).toBe('ui.tabs.calendar');
  });

  it('keeps the place name while it has several pages', () => {
    const hubs = hubsFor(['discover', 'requests', 'calendar', 'quality', 'tdarr']);
    expect(hubs).toEqual([
      { id: 'discover', place: 'discover', tabs: ['discover', 'requests', 'calendar'] },
      { id: 'quality', place: 'quality', tabs: ['quality', 'tdarr'] },
    ]);
  });

  it('puts the four most used places in the phone bar, in sidebar order', () => {
    const all = hubsFor([
      'overview',
      'issues',
      'discover',
      'calendar',
      'library',
      'storage',
      'quality',
      'tdarr',
      'cleaner',
      'gatekeeper',
      'indexers',
      'indexerInsights',
    ]);
    expect(phoneHubs(all, true).primary.map((h) => h.id)).toEqual([
      'home',
      'discover',
      'library',
      'downloads',
    ]);
  });

  it('ranks the phone bar by place, also when a place shows one page', () => {
    // No Seerr, and only the Blocked files page of Downloads: both places keep their rank.
    const all = hubsFor([
      'overview',
      'issues',
      'calendar',
      'library',
      'storage',
      'quality',
      'gatekeeper',
      'indexers',
    ]);
    expect(all.map((h) => h.id)).toEqual([
      'home',
      'calendar',
      'library',
      'quality',
      'gatekeeper',
      'indexers',
    ]);
    expect(phoneHubs(all, true).primary.map((h) => h.id)).toEqual([
      'home',
      'calendar',
      'library',
      'gatekeeper',
    ]);
  });
});
