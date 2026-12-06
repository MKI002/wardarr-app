import { describe, expect, it } from 'vitest';
import { hubLabelKey, hubsFor, phoneHubs } from './model';

describe('places', () => {
  it('names a place with one visible page after that page', () => {
    // A stack without Seerr: Discover only holds the calendar.
    const hubs = hubsFor(['calendar', 'library', 'settings']);
    expect(hubs.map((h) => h.id)).toEqual(['calendar', 'library']);
    expect(hubLabelKey('calendar')).toBe('ui.tabs.calendar');
  });

  it('keeps the place name while it has several pages', () => {
    const hubs = hubsFor(['discover', 'requests', 'calendar', 'quality', 'tdarr']);
    expect(hubs).toEqual([
      { id: 'discover', tabs: ['discover', 'requests', 'calendar'] },
      { id: 'quality', tabs: ['quality', 'tdarr'] },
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
});
