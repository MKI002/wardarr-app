import { describe, expect, it } from 'vitest';
import { hubLabelKey, hubsFor, pathOf, phoneHubs } from './model';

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

  it('shows People as a place of its own, named after its one page, behind the busier places', () => {
    const hubs = hubsFor(['overview', 'discover', 'people', 'library']);
    expect(hubs.map((h) => h.id)).toEqual(['overview', 'discover', 'people', 'library']);
    expect(hubLabelKey('people')).toBe('ui.hubs.people');
    // Nobody connected a media server: no People at all.
    expect(hubsFor(['overview', 'library']).some((h) => h.id === 'people')).toBe(false);
    // Over four places, the phone bar keeps the busier ones and People moves into the menu.
    const many = hubsFor(['overview', 'discover', 'people', 'library', 'quality', 'gatekeeper']);
    expect(phoneHubs(many, true).primary.map((h) => h.id)).not.toContain('people');
  });

  it('gives People its four pages, Automations last, and only the ones the admin sees', () => {
    const all = hubsFor(['overview', 'people', 'devices', 'signals', 'automations']);
    expect(all.find((h) => h.id === 'people')?.tabs).toEqual(['people', 'devices', 'signals', 'automations']);
    expect(hubsFor(['overview', 'people', 'devices']).find((h) => h.id === 'people')?.tabs).toEqual([
      'people',
      'devices',
    ]);
  });

  it('gives Delivery to Watching, and no longer lists Pause while streaming as a page of its own', () => {
    const hubs = hubsFor(['overview', 'now', 'origins', 'delivery', 'library']);
    expect(hubs.find((h) => h.id === 'watching')?.tabs).toEqual(['now', 'origins', 'delivery']);
    // Live TV and Music are pages of Watching too, after the ones above.
    expect(
      hubsFor(['overview', 'now', 'origins', 'delivery', 'liveTv', 'music']).find((h) => h.id === 'watching')
        ?.tabs,
    ).toEqual(['now', 'origins', 'delivery', 'liveTv', 'music']);
    expect(hubs.find((h) => h.id === 'library')?.tabs).toEqual(['library']);
    // Watching shows when the admin sees one of its pages; a person who sees neither has no such place.
    expect(hubsFor(['overview', 'library']).some((h) => h.id === 'watching')).toBe(false);
  });

  it('gives Watching its History tab for an admin who sees it, and nothing for anyone else', () => {
    const hubs = hubsFor(['overview', 'now', 'history']);
    expect(hubs.find((h) => h.id === 'watching')?.tabs).toEqual(['now', 'history']);
    expect(hubsFor(['overview', 'now']).find((h) => h.place === 'watching')?.tabs).toEqual(['now']);
    expect(pathOf('history')).toBe('/history');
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
