// The origin map: a globe drawn in the browser from map data that ships with
// Wardarr (Natural Earth; no tiles, no map service, nothing leaves Wardarr).
// It can be dragged, zoomed with the wheel, a pinch or the buttons, and turns
// into a flat map as it zooms in. Each place where plays came from shows the
// faces of the people who watched there, a glow that grows with its plays, and
// on hover who and how many. Places too close together at this zoom become one
// group; a click on a group zooms to it. Choosing a place or a person (here or
// in the list) flies the map there. The places are one Tab stop: the arrow
// keys go from place to place in the order of the list, Enter picks.
//
// The library is big, so this file is loaded only when the map first shows.
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import globeUrl from '../../assets/globe.json?url';
import type * as GeoJSON from 'geojson';
import { motion } from 'motion/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { alpha, boundsOf, circleRing, greatCircle, groupPoints, mix } from '../../lib/globe';
import { useCalm } from '../charts';
import { spring } from '../ui';
import { Avatar } from './Avatar';

maplibregl.setWorkerUrl(workerUrl);

type LngLat = [number, number];
type FC = GeoJSON.FeatureCollection;

interface GlobeData {
  countries: FC;
  labels: FC;
  towns: FC;
  lakes: FC;
  states: FC;
}

export interface GlobePerson {
  /** Null for plays of an account that belongs to nobody. */
  id: number | null;
  name: string;
  plays: number;
}

export interface GlobePlace {
  key: string;
  level: 'city' | 'region' | 'country';
  country: string;
  /** Where the database put it; null for a place known only as a country (drawn at the country). */
  point: LngLat | null;
  accuracyKm: number | null;
  plays: number;
  /** Short name for the label above the place ("Stuttgart"). */
  name: string;
  /** What a screen reader and the line under the map say about it. */
  label: string;
  /** Busiest first. */
  people: GlobePerson[];
}

export interface GlobeArc {
  id: string;
  a: string;
  b: string;
  strong: boolean;
}

// ------------------------------------------------------------------ data

let loaded: GlobeData | null = null;
function useGlobeData(): GlobeData | null | 'failed' {
  const [data, setData] = useState<GlobeData | null | 'failed'>(loaded);
  useEffect(() => {
    if (loaded) return;
    let live = true;
    fetch(globeUrl)
      .then((r) => (r.ok ? (r.json() as Promise<GlobeData>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        loaded = d;
        if (live) setData(d);
      })
      .catch(() => live && setData('failed'));
    return () => {
      live = false;
    };
  }, []);
  return data;
}

// --------------------------------------------------------------- colours

interface Palette {
  space: string;
  ocean: string;
  land: string;
  border: string;
  states: string;
  label: string;
  halo: string;
  accent: string;
  text: string;
  dark: boolean;
}

/** The map's colours, mixed from the theme's tokens (the map cannot read CSS variables). */
function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const dark = document.documentElement.dataset.theme === 'dark';
  const bg = v('--bg', '#0e0f16');
  const surface = v('--surface', '#161824');
  const surface2 = v('--surface-2', '#1e2130');
  const border = v('--border', '#2b2f42');
  const muted = v('--muted', '#a3a7ba');
  const accent = v('--accent', '#9d8cff');
  const text = v('--text', '#e9eaf2');
  const land = dark ? mix(surface2, border, 0.35) : surface;
  return {
    space: surface,
    ocean: dark ? mix(bg, surface, 0.4) : mix(surface2, accent, 0.06),
    land,
    border: dark ? mix(border, muted, 0.22) : mix(border, muted, 0.25),
    states: mix(land, border, dark ? 0.9 : 0.8),
    label: dark ? mix(muted, land, 0.25) : muted,
    halo: land,
    accent,
    text,
    dark,
  };
}

const FONT = ['system-ui', 'sans-serif'];
const EMPTY: FC = { type: 'FeatureCollection', features: [] };

function buildStyle(
  p: Palette,
  data: GlobeData,
  countryNames: (code: string) => string,
): maplibregl.StyleSpecification {
  const labels: FC = {
    type: 'FeatureCollection',
    features: data.labels.features.map((f) => ({
      ...f,
      properties: { ...f.properties, name: countryNames(String(f.properties?.c ?? '')) },
    })),
  };
  const countryLabel = (id: string, filter: maplibregl.FilterSpecification, minzoom: number) =>
    ({
      id,
      type: 'symbol',
      source: 'labels',
      minzoom,
      filter,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': FONT,
        'text-size': ['interpolate', ['linear'], ['zoom'], 2, 11, 6, 14],
        'text-max-width': 7,
        'text-padding': 6,
      },
      paint: { 'text-color': p.label, 'text-halo-color': p.halo, 'text-halo-width': 1.2 },
    }) as maplibregl.LayerSpecification;
  const towns = (id: string, filter: maplibregl.FilterSpecification, minzoom: number) =>
    [
      {
        id: `${id}-dot`,
        type: 'circle',
        source: 'towns',
        minzoom,
        filter,
        paint: { 'circle-radius': 2, 'circle-color': p.label },
      },
      {
        id,
        type: 'symbol',
        source: 'towns',
        minzoom,
        filter,
        layout: {
          'text-field': ['get', 'n'],
          'text-font': FONT,
          'text-size': 11,
          'text-anchor': 'left',
          'text-offset': [0.6, 0],
          'text-padding': 4,
          'text-optional': true,
        },
        paint: { 'text-color': p.label, 'text-halo-color': p.halo, 'text-halo-width': 1.2 },
      },
    ] as maplibregl.LayerSpecification[];
  return {
    version: 8,
    projection: { type: 'globe' },
    sky: {
      'sky-color': p.space,
      'horizon-color': mix(p.space, p.accent, p.dark ? 0.18 : 0.12),
      'sky-horizon-blend': 0.6,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.6, 7, 0],
    },
    sources: {
      countries: { type: 'geojson', data: data.countries },
      lakes: { type: 'geojson', data: data.lakes },
      states: { type: 'geojson', data: data.states },
      labels: { type: 'geojson', data: labels },
      towns: { type: 'geojson', data: data.towns },
      places: { type: 'geojson', data: EMPTY },
      blockers: { type: 'geojson', data: EMPTY },
      arcs: { type: 'geojson', data: EMPTY },
      doubt: { type: 'geojson', data: EMPTY },
    },
    layers: [
      { id: 'ocean', type: 'background', paint: { 'background-color': p.ocean } },
      { id: 'land', type: 'fill', source: 'countries', paint: { 'fill-color': p.land } },
      {
        id: 'land-chosen',
        type: 'fill',
        source: 'countries',
        filter: ['in', ['get', 'c'], ['literal', []]],
        paint: { 'fill-color': mix(p.land, p.accent, p.dark ? 0.2 : 0.12) },
      },
      { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': p.ocean } },
      {
        id: 'states',
        type: 'line',
        source: 'states',
        minzoom: 4,
        paint: { 'line-color': p.states, 'line-width': 0.8 },
      },
      {
        id: 'borders',
        type: 'line',
        source: 'countries',
        paint: {
          'line-color': p.border,
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 6, 1.2],
        },
      },
      // The glow under each place: wider and brighter for more plays.
      {
        id: 'glow',
        type: 'circle',
        source: 'places',
        paint: {
          'circle-radius': ['get', 'r'],
          'circle-color': p.accent,
          'circle-blur': 1,
          'circle-opacity': [
            'interpolate',
            ['linear'],
            ['get', 'weight'],
            0,
            p.dark ? 0.35 : 0.25,
            1,
            p.dark ? 0.75 : 0.55,
          ],
          'circle-pitch-alignment': 'viewport',
        },
      },
      {
        id: 'doubt',
        type: 'fill',
        source: 'doubt',
        paint: { 'fill-color': alpha(p.accent, p.dark ? 0.16 : 0.12) },
      },
      {
        id: 'doubt-edge',
        type: 'line',
        source: 'doubt',
        paint: { 'line-color': alpha(p.accent, 0.55), 'line-width': 1 },
      },
      ...towns('towns-1', ['any', ['==', ['get', 'cap'], 1], ['<=', ['get', 'r'], 1]], 3),
      ...towns('towns-2', ['all', ['!=', ['get', 'cap'], 1], ['in', ['get', 'r'], ['literal', [2, 3]]]], 4.5),
      ...towns('towns-3', ['all', ['!=', ['get', 'cap'], 1], ['>', ['get', 'r'], 3]], 6),
      countryLabel('countries-1', ['<=', ['get', 'z'], 2], 1.4),
      countryLabel('countries-2', ['==', ['get', 'z'], 3], 2.4),
      countryLabel('countries-3', ['==', ['get', 'z'], 4], 3.4),
      countryLabel('countries-4', ['>=', ['get', 'z'], 5], 4.4),
      // Invisible squares where the faces sit, so no town or country name is written under one.
      {
        id: 'blockers',
        type: 'symbol',
        source: 'blockers',
        layout: {
          'text-field': '\u2588',
          'text-font': FONT,
          'text-size': ['get', 'size'],
          'text-allow-overlap': true,
          'text-padding': 4,
        },
        paint: { 'text-opacity': 0 },
      },
      {
        id: 'arcs',
        type: 'line',
        source: 'arcs',
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': p.text,
          'line-width': ['case', ['get', 'strong'], 2.5, 1.5],
          'line-dasharray': [2, 2],
        },
      },
    ],
  };
}

// -------------------------------------------------------------- the map

const MIN_PUCK = 38;
const MAX_PUCK = 60;
/** Places closer than this many px (between their middles) become one group. */
const GROUP_PX = 50;
const MAX_ZOOM = 9;

interface Spot {
  place: GlobePlace;
  at: LngLat;
}

interface Group {
  /** The busiest member's key: the group stands at that place. */
  key: string;
  members: Spot[];
  /** The map marker's element, which the group's face is drawn into. */
  el: HTMLDivElement;
}

export default function GlobeMap({
  places,
  arcs,
  selected,
  onSelect,
  hovered,
  onHover,
  person,
  label,
  summary,
  failedText,
}: {
  places: GlobePlace[];
  arcs: GlobeArc[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  /** A place the pointer is on in the list: lit on the map too. */
  hovered: string | null;
  onHover: (key: string | null) => void;
  /** The chosen person, whose places the map flies to. */
  person: number | null;
  label: string;
  summary: string | null;
  failedText: string;
}) {
  const { t, i18n } = useTranslation();
  const calm = useCalm();
  const data = useGlobeData();
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [broken, setBroken] = useState(false);

  const countryName = useMemo(() => {
    let names: Intl.DisplayNames | null = null;
    try {
      names = new Intl.DisplayNames([i18n.language], { type: 'region' });
    } catch {
      names = null;
    }
    return (code: string) => {
      try {
        return names?.of(code) ?? code;
      } catch {
        return code;
      }
    };
  }, [i18n.language]);

  // Where a place known only as a country is drawn, and how far its country reaches.
  const countries = useMemo(() => {
    const out = new Map<string, { label: LngLat; bounds: [LngLat, LngLat] | null }>();
    if (!data || data === 'failed') return out;
    for (const f of data.labels.features) {
      const c = String(f.properties?.c ?? '');
      out.set(c, { label: (f.geometry as GeoJSON.Point).coordinates as LngLat, bounds: null });
    }
    for (const f of data.countries.features) {
      const c = String(f.properties?.c ?? '');
      const entry = out.get(c);
      if (!entry) continue;
      const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
      // The biggest piece only: France without its islands far away, the USA without Alaska.
      let best: GeoJSON.Position[] = [];
      for (const poly of polys) if ((poly[0]?.length ?? 0) > best.length) best = poly[0] ?? [];
      entry.bounds = boundsOf(best as LngLat[]);
    }
    return out;
  }, [data]);

  const spots: Spot[] = useMemo(
    () =>
      places.flatMap((place) => {
        const at = place.point ?? countries.get(place.country)?.label ?? null;
        return at ? [{ place, at }] : [];
      }),
    [places, countries],
  );

  // ---- create the map once its data is there
  useEffect(() => {
    const el = box.current;
    if (!el || !data || data === 'failed') return;
    let m: maplibregl.Map;
    try {
      m = new maplibregl.Map({
        container: el,
        style: buildStyle(readPalette(), data, countryName),
        center: [10, 30],
        zoom: 1.2,
        minZoom: 0.4,
        maxZoom: MAX_ZOOM,
        attributionControl: false,
        renderWorldCopies: false,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        // On a phone one finger scrolls the page; two move the map.
        cooperativeGestures: window.matchMedia('(pointer: coarse)').matches,
        fadeDuration: 0,
      });
    } catch {
      // The browser said it can draw but could not make the map (WebGL turned off on the way): say so.
      queueMicrotask(() => setBroken(true));
      return;
    }
    m.touchZoomRotate.disableRotation();
    m.keyboard.disableRotation();
    m.getCanvas().setAttribute('aria-label', t('origins.map.canvas'));
    // The places sit in the map's own layer above the canvas: that layer is the group a screen reader hears.
    m.getCanvasContainer().setAttribute('role', 'group');
    m.getCanvasContainer().setAttribute('aria-label', label);
    m.on('load', () => setMap(m));
    m.on('error', () => undefined);
    return () => {
      setMap(null);
      m.remove();
    };
    // The style follows the theme below; the map itself is made once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // ---- follow the theme
  useEffect(() => {
    if (!map || !data || data === 'failed') return;
    const restyle = () => {
      const style = buildStyle(readPalette(), data, countryName);
      map.setStyle(style, { diff: true });
    };
    const mo = new MutationObserver(restyle);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, [map, data, countryName]);

  // ---- data layers: glow, lines, chosen countries
  const maxPlays = Math.max(1, ...places.map((p) => p.plays));
  const size = useCallback(
    (plays: number) => MIN_PUCK + (MAX_PUCK - MIN_PUCK) * Math.sqrt(Math.min(1, plays / maxPlays)),
    [maxPlays],
  );
  useEffect(() => {
    if (!map) return;
    const apply = () => {
      const src = (id: string) => map.getSource(id) as maplibregl.GeoJSONSource | undefined;
      src('places')?.setData({
        type: 'FeatureCollection',
        features: spots.map((s) => ({
          type: 'Feature',
          properties: {
            weight: Math.sqrt(Math.min(1, s.place.plays / maxPlays)),
            r: Math.round(size(s.place.plays) * 1.15 + 14),
          },
          geometry: { type: 'Point', coordinates: s.at },
        })),
      });
      src('blockers')?.setData({
        type: 'FeatureCollection',
        features: spots.map((s) => ({
          type: 'Feature',
          properties: { size: Math.round(size(s.place.plays) * 1.25) },
          geometry: { type: 'Point', coordinates: s.at },
        })),
      });
      const at = new Map(spots.map((s) => [s.place.key, s.at]));
      src('arcs')?.setData({
        type: 'FeatureCollection',
        features: arcs.flatMap((a) => {
          const from = at.get(a.a);
          const to = at.get(a.b);
          return from && to
            ? [
                {
                  type: 'Feature' as const,
                  properties: { strong: a.strong },
                  geometry: { type: 'LineString' as const, coordinates: greatCircle(from, to) },
                },
              ]
            : [];
        }),
      });
      const codes = [...new Set(places.filter((p) => p.level === 'country').map((p) => p.country))];
      if (map.getLayer('land-chosen')) map.setFilter('land-chosen', ['in', ['get', 'c'], ['literal', codes]]);
    };
    if (map.isStyleLoaded()) apply();
    // A new style (the theme changed) starts with empty sources: fill them again.
    map.on('style.load', apply);
    map.on('styledata', apply);
    return () => {
      map.off('style.load', apply);
      map.off('styledata', apply);
    };
  }, [map, spots, arcs, places, maxPlays, size]);

  // ---- groups of places that sit close together at this zoom, each one map marker that React draws into
  const [groups, setGroups] = useState<Group[]>([]);
  useEffect(() => {
    if (!map) return;
    let frame = 0;
    let last = '';
    const markers = new Map<string, { marker: maplibregl.Marker; el: HTMLDivElement }>();
    const regroup = () => {
      frame = 0;
      const pts = spots.map((s) => {
        const p = map.project(s.at);
        return { key: s.place.key, x: p.x, y: p.y, plays: s.place.plays, spot: s };
      });
      const found = groupPoints(pts, GROUP_PX);
      const sig = found.map((g) => `${g.key}:${g.members.map((m) => m.key).join(',')}`).join('|');
      if (sig === last) return;
      last = sig;
      const live = new Set(found.map((g) => g.key));
      for (const [key, m] of markers) {
        if (live.has(key)) continue;
        m.marker.remove();
        markers.delete(key);
      }
      const next: Group[] = found.map((g) => {
        const members = g.members.map((m) => m.spot);
        let m = markers.get(g.key);
        if (!m) {
          const el = document.createElement('div');
          el.className = 'origin-marker';
          const marker = new maplibregl.Marker({ element: el, anchor: 'center', opacityWhenCovered: '0' })
            .setLngLat(members[0]!.at)
            .addTo(map);
          m = { marker, el };
          markers.set(g.key, m);
        }
        return { key: g.key, members, el: m.el };
      });
      setGroups(next);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(regroup);
    };
    regroup();
    map.on('move', schedule);
    map.on('resize', schedule);
    return () => {
      map.off('move', schedule);
      map.off('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
      for (const m of markers.values()) m.marker.remove();
      setGroups([]);
    };
  }, [map, spots]);

  // ---- what is lit: the pointer or the focus here, the pointer in the list, the choice
  const [active, setActive] = useState<string | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const lit = active ?? hovered;
  const litGroup = groups.find((g) => g.members.some((m) => m.place.key === lit))?.key ?? null;
  const selectedGroup = groups.find((g) => g.members.some((m) => m.place.key === selected))?.key ?? null;
  useEffect(() => onHover(active), [active, onHover]);

  // The area the database says a place may really be in, while it is lit or chosen.
  const doubtKey = lit ?? selected;
  useEffect(() => {
    if (!map) return;
    const s = spots.find((x) => x.place.key === doubtKey);
    const km = s?.place.point && s.place.level !== 'country' ? (s.place.accuracyKm ?? 0) : 0;
    const apply = () =>
      (map.getSource('doubt') as maplibregl.GeoJSONSource | undefined)?.setData(
        km >= 100 && s
          ? {
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: { type: 'Polygon', coordinates: [circleRing(s.at, km)] },
                },
              ],
            }
          : EMPTY,
      );
    if (map.isStyleLoaded()) apply();
    map.on('styledata', apply);
    return () => {
      map.off('styledata', apply);
    };
  }, [map, spots, doubtKey]);

  // ---- the camera: fly to what was chosen, or show all places
  const fitAll = useCallback(
    (m: maplibregl.Map, animate: boolean) => {
      const pts: LngLat[] = [];
      for (const s of spots) {
        if (s.place.point) pts.push(s.at);
        else {
          const b = countries.get(s.place.country)?.bounds;
          if (b) pts.push(b[0], b[1]);
          else pts.push(s.at);
        }
      }
      const b = boundsOf(pts);
      const duration = animate && !calm ? 1400 : 0;
      if (!b) return void m.easeTo({ center: [10, 30], zoom: 1.2, duration });
      const spanLon = b[1][0] - b[0][0];
      const spanLat = b[1][1] - b[0][1];
      // Places all over the world: the whole globe, turned to face them.
      if (spanLon > 120 || spanLat > 70)
        return void m.easeTo({
          center: [(b[0][0] + b[1][0]) / 2, Math.max(-50, Math.min(55, (b[0][1] + b[1][1]) / 2))],
          zoom: 1.2,
          duration,
        });
      m.fitBounds(b, { padding: 70, maxZoom: 6, duration, linear: false });
    },
    [spots, countries, calm],
  );
  const flyToPlace = useCallback(
    (m: maplibregl.Map, key: string) => {
      const s = spots.find((x) => x.place.key === key);
      if (!s) return;
      const duration = calm ? 0 : 1600;
      if (!s.place.point) {
        const b = countries.get(s.place.country)?.bounds;
        if (b) return void m.fitBounds(b, { padding: 50, maxZoom: 5.5, duration });
      }
      m.flyTo({ center: s.at, zoom: Math.min(6, Math.max(m.getZoom(), 5.5)), duration, essential: true });
    },
    [spots, countries, calm],
  );
  const placesKey = spots.map((s) => s.place.key).join('|');
  const shot = useRef<string | null>(null);
  useEffect(() => {
    if (!map) return;
    const view = `${selected ?? ''}#${person ?? ''}#${selected ? '' : placesKey}`;
    if (shot.current === view) return;
    const first = shot.current === null;
    shot.current = view;
    if (selected && spots.some((s) => s.place.key === selected)) flyToPlace(map, selected);
    else fitAll(map, !first);
  }, [map, selected, person, placesKey, spots, fitAll, flyToPlace]);

  // ---- keyboard: the places are one Tab stop, in the order of the list
  const order = useMemo(() => {
    const rank = new Map(places.map((p, i) => [p.key, i]));
    return [...groups].sort(
      (a, b) => (rank.get(a.members[0]!.place.key) ?? 0) - (rank.get(b.members[0]!.place.key) ?? 0),
    );
  }, [groups, places]);
  const [stop, setStop] = useState(0);
  const at = Math.max(0, Math.min(stop, order.length - 1));
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const go = (i: number) => {
    const next = Math.max(0, Math.min(order.length - 1, i));
    setStop(next);
    const g = order[next];
    if (!g) return;
    // The map never scrolls itself to a focused place (it would slide under its frame); it moves to it instead.
    buttons.current.get(g.key)?.focus({ preventScroll: true });
    if (map && !map.getBounds().contains(g.members[0]!.at))
      map.easeTo({ center: g.members[0]!.at, duration: calm ? 0 : 500 });
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    setKeyboard(true);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(order.length - 1);
    else return;
    e.preventDefault();
  };

  const pick = (g: Group) => {
    if (g.members.length === 1) {
      const key = g.members[0]!.place.key;
      onSelect(selected === key ? null : key);
      return;
    }
    // A group: zoom in until its places come apart.
    if (!map) return;
    const b = boundsOf(g.members.map((m) => m.at));
    if (!b) return;
    const same = b[0][0] === b[1][0] && b[0][1] === b[1][1];
    if (same)
      map.flyTo({ center: b[0], zoom: Math.min(MAX_ZOOM, map.getZoom() + 2), duration: calm ? 0 : 900 });
    else map.fitBounds(b, { padding: 90, maxZoom: MAX_ZOOM, duration: calm ? 0 : 1100 });
  };

  const shownKey = active ?? selected;
  const shown = places.find((p) => p.key === shownKey) ?? null;

  if (data === 'failed' || broken)
    return (
      <p className="grid h-full place-items-center p-4 text-center text-sm text-muted" role="status">
        {failedText}
      </p>
    );

  return (
    <div className="flex flex-col gap-2">
      <div
        className="relative w-full overflow-hidden rounded-xl border border-border bg-surface [&_.maplibregl-canvas]:outline-none [&_.maplibregl-canvas:focus-visible]:ring-2 [&_.maplibregl-canvas:focus-visible]:ring-accent [&_.maplibregl-canvas:focus-visible]:ring-inset"
        style={{ height: 'clamp(340px, 46vw, 560px)' }}
        onPointerMove={() => setKeyboard(false)}
      >
        {/* The library makes its container `position: relative`; the inline style keeps it filling the frame. */}
        <div ref={box} style={{ position: 'absolute', inset: 0 }} />
        {!map ? (
          <p
            className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-muted"
            role="status"
          >
            {t('origins.map.loading')}
          </p>
        ) : null}
        {map ? (
          <Controls
            onZoomIn={() => map.zoomIn({ duration: calm ? 0 : 300 })}
            onZoomOut={() => map.zoomOut({ duration: calm ? 0 : 300 })}
            onFit={() => {
              onSelect(null);
              shot.current = null;
              fitAll(map, true);
            }}
            onWorld={() => map.easeTo({ zoom: 1.1, duration: calm ? 0 : 1200 })}
          />
        ) : null}
        {map
          ? order.map((g, i) => {
              return createPortal(
                <Puck
                  group={g}
                  size={size(g.members.reduce((s, m) => s + m.place.plays, 0))}
                  chosen={g.key === selectedGroup}
                  lit={g.key === litGroup}
                  tabStop={i === at}
                  calm={calm}
                  buttonRef={(b) => {
                    if (b) buttons.current.set(g.key, b);
                    else buttons.current.delete(g.key);
                  }}
                  onPick={() => pick(g)}
                  onKey={(e) => onKey(e, i)}
                  onFocus={() => {
                    setStop(i);
                    setActive(g.members[0]!.place.key);
                  }}
                  onBlur={() => setActive((a) => (g.members.some((m) => m.place.key === a) ? null : a))}
                  onEnter={() => setActive(g.members[0]!.place.key)}
                  onLeave={() => setActive((a) => (g.members.some((m) => m.place.key === a) ? null : a))}
                />,
                g.el,
                g.key,
              );
            })
          : null}
      </div>
      {/* Live only for the keyboard: a pointer passing over a place does not talk over the screen reader. */}
      <p className="min-h-5 text-sm text-pretty" role="status" aria-live={keyboard ? 'polite' : 'off'}>
        {shown ? shown.label : summary}
      </p>
    </div>
  );
}

// -------------------------------------------------------------- controls

function Controls({
  onZoomIn,
  onZoomOut,
  onFit,
  onWorld,
}: {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onWorld: () => void;
}) {
  const { t } = useTranslation();
  const btn =
    'grid size-9 place-items-center text-muted hover:bg-surface-2 hover:text-text focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:size-11';
  const icon = (d: ReactNode) => (
    <svg
      viewBox="0 0 20 20"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      aria-hidden
    >
      {d}
    </svg>
  );
  return (
    <div className="absolute top-3 right-3 z-10 flex flex-col gap-2">
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
        <button
          type="button"
          className={btn}
          onClick={onZoomIn}
          aria-label={t('origins.map.zoomIn')}
          title={t('origins.map.zoomIn')}
        >
          {icon(<path d="M10 4v12M4 10h12" strokeLinecap="round" />)}
        </button>
        <button
          type="button"
          className={btn}
          onClick={onZoomOut}
          aria-label={t('origins.map.zoomOut')}
          title={t('origins.map.zoomOut')}
        >
          {icon(<path d="M4 10h12" strokeLinecap="round" />)}
        </button>
      </div>
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
        <button
          type="button"
          className={btn}
          onClick={onFit}
          aria-label={t('origins.map.fit.places')}
          title={t('origins.map.fit.places')}
        >
          {icon(
            <>
              <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="10" cy="10" r="2.2" fill="currentColor" stroke="none" />
            </>,
          )}
        </button>
        <button
          type="button"
          className={btn}
          onClick={onWorld}
          aria-label={t('origins.map.fit.world')}
          title={t('origins.map.fit.world')}
        >
          {icon(
            <>
              <circle cx="10" cy="10" r="7" />
              <path d="M3 10h14M10 3c2.2 2 3.2 4.4 3.2 7s-1 5-3.2 7c-2.2-2-3.2-4.4-3.2-7s1-5 3.2-7z" />
            </>,
          )}
        </button>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- puck

const lists = new Intl.ListFormat('en', { type: 'conjunction' });
/** "A, B and C", or the first three and how many more. */
function listOf(names: string[]): string {
  return names.length > 3
    ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
    : lists.format(names);
}

/** The people of a group, busiest first, each once. */
function peopleOf(members: Spot[]): GlobePerson[] {
  const by = new Map<string, GlobePerson>();
  for (const m of members)
    for (const p of m.place.people) {
      const k = p.id === null ? `n:${p.name}` : String(p.id);
      const e = by.get(k);
      if (e) e.plays += p.plays;
      else by.set(k, { ...p });
    }
  return [...by.values()].sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name));
}

function Puck({
  group,
  size,
  chosen,
  lit,
  tabStop,
  calm,
  buttonRef,
  onPick,
  onKey,
  onFocus,
  onBlur,
  onEnter,
  onLeave,
}: {
  group: { key: string; members: Spot[] };
  size: number;
  chosen: boolean;
  lit: boolean;
  tabStop: boolean;
  calm: boolean;
  buttonRef: (b: HTMLButtonElement | null) => void;
  onPick: () => void;
  onKey: (e: KeyboardEvent) => void;
  onFocus: () => void;
  onBlur: () => void;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const many = group.members.length > 1;
  const lead = group.members[0]!.place;
  const people = peopleOf(group.members);
  const plays = group.members.reduce((s, m) => s + m.place.plays, 0);
  const face = people[0] ?? null;
  const more = people.slice(1, 3);
  const extra = people.length - 1 - more.length;
  const country = !many && lead.level === 'country';
  const names = group.members.map((m) => m.place.name);
  const aria = many
    ? t('origins.map.group', {
        places: t('origins.places', { count: group.members.length }),
        names: listOf(names),
        plays: t('origins.plays', { count: plays }),
      })
    : lead.label;
  const ring = chosen ? 'var(--text)' : 'var(--accent)';
  // A lit or chosen place, and its card, sit above its neighbours: the marker it is drawn into is raised.
  const self = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = self.current?.parentElement;
    if (host) host.style.zIndex = lit ? '3' : chosen ? '2' : '1';
  }, [lit, chosen]);

  return (
    <div ref={self} className="relative" style={{ width: size, height: size }}>
      {/* The glow is drawn by the map; a stack behind the face says "more than one place here". */}
      {many ? (
        <span
          aria-hidden
          className="absolute rounded-full border-2 bg-surface"
          style={{ inset: 0, transform: 'translate(5px, -5px)', borderColor: 'var(--accent)' }}
        />
      ) : null}
      <motion.button
        ref={buttonRef}
        type="button"
        aria-label={aria}
        aria-pressed={many ? undefined : chosen}
        tabIndex={tabStop ? 0 : -1}
        onClick={onPick}
        onKeyDown={onKey}
        onFocus={onFocus}
        onBlur={onBlur}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
        initial={calm ? false : { scale: 0.6, opacity: 0 }}
        animate={{ scale: chosen || lit ? 1.12 : 1, opacity: 1 }}
        transition={calm ? { duration: 0 } : spring}
        className="absolute inset-0 grid cursor-pointer place-items-center rounded-full bg-surface p-[3px] focus-visible:outline-none"
        style={{
          border: `2.5px ${country ? 'dashed' : 'solid'} ${ring}`,
          boxShadow:
            lit || chosen
              ? `0 0 0 4px color-mix(in oklab, var(--accent) 35%, transparent), 0 8px 24px -6px color-mix(in oklab, var(--accent) 70%, transparent)`
              : '0 4px 14px -4px color-mix(in oklab, var(--bg) 80%, transparent)',
        }}
      >
        {face ? (
          <Avatar id={face.id} name={face.name} size={size - 11} />
        ) : (
          <Avatar id={null} name="" size={size - 11} />
        )}
      </motion.button>
      {/* Others who watched here: small faces on the edge. */}
      {more.length > 0 ? (
        <span aria-hidden className="pointer-events-none absolute -bottom-1 -left-2 flex -space-x-2">
          {more.map((p) => (
            <span key={`${p.id}-${p.name}`} className="rounded-full ring-2 ring-surface">
              <Avatar id={p.id} name={p.name} size={20} />
            </span>
          ))}
          {extra > 0 ? (
            <span className="grid h-5 min-w-5 place-items-center rounded-full bg-surface-2 px-1 text-[10px] font-semibold text-muted ring-2 ring-surface tabular-nums">
              +{extra}
            </span>
          ) : null}
        </span>
      ) : null}
      {/* Plays, always: the size and glow say more or fewer, the number says how many. */}
      <span
        aria-hidden
        className="pointer-events-none absolute -right-2 -bottom-1 grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-contrast ring-2 ring-surface tabular-nums"
      >
        {plays}
      </span>
      {lit || chosen ? (
        <Card members={group.members} people={people} plays={plays} many={many} size={size} calm={calm} />
      ) : null}
    </div>
  );
}

/** What a lit place says above itself: where, how many plays, and who watched there. */
function Card({
  members,
  people,
  plays,
  many,
  size,
  calm,
}: {
  members: Spot[];
  people: GlobePerson[];
  plays: number;
  many: boolean;
  size: number;
  calm: boolean;
}) {
  const { t } = useTranslation();
  const lead = members[0]!.place;
  const shown = people.slice(0, 4);
  return (
    <motion.div
      aria-hidden
      initial={calm ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: calm ? 0 : 0.16 }}
      className="pointer-events-none absolute left-1/2 w-max max-w-60 -translate-x-1/2 rounded-lg border border-border bg-surface px-3 py-2 text-left shadow-lg"
      style={{ bottom: size + 12 }}
    >
      <p className="text-sm font-semibold text-text">
        {many ? t('origins.places', { count: members.length }) : lead.name}
      </p>
      <p className="text-xs text-muted tabular-nums">
        {many ? listOf(members.map((m) => m.place.name)) : t('origins.plays', { count: plays })}
      </p>
      {shown.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1">
          {shown.map((p) => (
            <li key={`${p.id}-${p.name}`} className="flex items-center gap-2 text-xs">
              <Avatar id={p.id} name={p.name} size={20} />
              <span className="min-w-0 flex-1 truncate text-text">
                {p.id === null ? t('origins.map.nobody') : p.name}
              </span>
              <span className="text-muted tabular-nums">{t('origins.plays', { count: p.plays })}</span>
            </li>
          ))}
          {people.length > shown.length ? (
            <li className="text-xs text-muted">
              {t('origins.map.morePeople', { count: people.length - shown.length })}
            </li>
          ) : null}
        </ul>
      ) : null}
      {many ? <p className="mt-1.5 text-xs text-muted">{t('origins.map.zoomToSee')}</p> : null}
    </motion.div>
  );
}
