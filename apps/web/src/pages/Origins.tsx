// Watching > Origins: where plays came from. A map drawn from a file that
// ships with Wardarr, a ranked list of the same places (the text of the map),
// the pairs of one person in two far-apart places at once, and the latest
// plays of a chosen place. A click on a place or a person narrows the whole
// page; everything but the latest plays is re-added in the browser from the
// groups the server sent. Admins only: places and who was there are personal.
import { PAIR_LIMITS } from '@wardarr/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { RankedBars, tint, type RankedBar } from '../components/charts';
import { BIG_NUMBER, Odometer, PageHeader } from '../components/dash';
import { DbipCredit } from '../components/origins/DbipCredit';
import { Avatar } from '../components/origins/Avatar';
import type { GlobePlace } from '../components/origins/GlobeMap';
import { OriginMap, type MapArc, type MapMark } from '../components/origins/OriginMap';
import {
  Button,
  Card,
  Choice,
  Disclosure,
  EmptyState,
  InlineError,
  SectionTitle,
  Skeleton,
  useLoadError,
} from '../components/ui';
import { api } from '../lib/api';
import { loadError } from '../lib/errors';
import { formatDuration } from '../lib/format';
import { canDrawGlobe } from '../lib/globe';
import {
  isClass,
  outsideShare,
  personRows,
  placeRows,
  spotOfPlace,
  totals,
  visiblePairs,
  type Filter,
  type Report,
  type ReportPlace,
} from '../lib/origins';

const RANGES = [7, 30, 90, 365] as const;
/** Rows shown before "Show all". */
const FIRST = 8;
const FIRST_PAIRS = 3;
const PLAYS_HERE = 8;

const nb = (s: string) => s.replace(/ /g, ' ');

// The interactive map and its library load only when a map first shows.
const GlobeMap = lazy(() => import('../components/origins/GlobeMap'));

interface PlayHere {
  id: number;
  title: string;
  subtitle: string | null;
  startedAt: string;
  playedMs: number;
  client: string | null;
  person: { id: number; name: string } | null;
  network: string | null;
  accuracyKm: number | null;
}

/** Names of places and countries in the reader's language; the database's own names for towns and regions are English. */
function useNames() {
  const { t, i18n } = useTranslation();
  return useMemo(() => {
    let regions: Intl.DisplayNames | null = null;
    try {
      regions = new Intl.DisplayNames([i18n.language], { type: 'region' });
    } catch {
      regions = null;
    }
    const country = (code: string) => {
      try {
        return regions?.of(code) ?? code;
      } catch {
        return code;
      }
    };
    const place = (p: ReportPlace): string => {
      if (isClass(p.level)) return t(`origins.classes.${p.level}.label`);
      const c = country(p.country ?? '');
      return p.city ? `${p.city}, ${c}` : p.region ? `${p.region}, ${c}` : c;
    };
    return { country, place };
  }, [t, i18n.language]);
}

export function OriginsPage() {
  const { t } = useTranslation();
  const search = useSearch({ from: '/origins' });
  const navigate = useNavigate({ from: '/origins' });
  const days = search.range ?? 30;
  const setSearch = (next: {
    range?: number;
    place?: string | null;
    person?: number | null;
    by?: 'people' | null;
  }) =>
    void navigate({
      search: (s) => ({
        ...s,
        ...(next.range !== undefined
          ? { range: next.range === 30 ? undefined : (next.range as 7 | 90 | 365) }
          : {}),
        ...(next.place !== undefined ? { place: next.place ?? undefined } : {}),
        ...(next.person !== undefined ? { person: next.person ?? undefined } : {}),
        ...(next.by !== undefined ? { by: next.by ?? undefined } : {}),
      }),
      replace: true,
    });
  const q = useQuery({
    queryKey: ['streamsOrigins', days],
    queryFn: () => api<Report>(`/api/streams/origins?days=${days}`),
    // A new range keeps the old numbers on screen until the new ones are in.
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
  const failed = useLoadError(q);
  const data = q.data;
  const loadingRange = q.isPlaceholderData;
  const rangeFailed = q.isError && !!data;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t('ui.tabs.origins')}
        intro={t('origins.intro')}
        actions={
          <div className="flex items-center gap-3">
            {/* Text, not dimming: the numbers stay as readable as they were. */}
            <span role="status" className="text-sm text-muted">
              {loadingRange ? t('origins.range.updating') : ''}
            </span>
            <Choice
              hideLabel
              label={t('origins.range.label')}
              value={String(days)}
              onChange={(v) => setSearch({ range: Number(v) })}
              options={RANGES.map((d) => [String(d), t('origins.range.days', { count: d })])}
            />
          </div>
        }
      />
      {rangeFailed ? (
        <InlineError
          message={t('origins.errors.range', { count: days })}
          onRetry={() => void q.refetch()}
          busy={q.isFetching}
        />
      ) : failed.error && !data ? (
        <InlineError
          {...loadError(t, 'origins.errors.load', failed.error)}
          onRetry={() => void q.refetch()}
          busy={failed.retrying}
        />
      ) : null}
      {!data ? (
        failed.error ? null : (
          <div className="flex flex-col gap-6" role="status" aria-busy>
            <Skeleton className="h-44" />
            <Skeleton className="h-96" />
          </div>
        )
      ) : (
        <div className="flex flex-col gap-6" aria-busy={loadingRange || undefined}>
          <Body
            report={data}
            place={search.place ?? null}
            person={search.person ?? null}
            by={search.by === 'people' ? 'people' : 'places'}
            setSearch={setSearch}
          />
        </div>
      )}
    </div>
  );
}

function Body({
  report,
  place: placeParam,
  person: personParam,
  by,
  setSearch,
}: {
  report: Report;
  place: string | null;
  person: number | null;
  by: 'places' | 'people';
  setSearch: (next: { place?: string | null; person?: number | null; by?: 'people' | null }) => void;
}) {
  const { t } = useTranslation();
  const names = useNames();
  // An address from an old link or another range that no longer names anything is ignored.
  const filter: Filter = {
    place: placeParam && report.places.some((p) => p.key === placeParam) ? placeParam : null,
    person: personParam !== null && report.people.some((p) => p.id === personParam) ? personParam : null,
  };
  const root = useRef<HTMLDivElement>(null);
  // Something chosen in the address (a link, or another range) that has no plays in this time.
  const gone =
    (placeParam !== null && filter.place === null) || (personParam !== null && filter.person === null);
  const chosen = filter.place !== null || filter.person !== null;
  // Escape lets go of the choice from anywhere on the page, unless something else (a dialog, a text field) is using it.
  useEffect(() => {
    if (!chosen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      const typing =
        !!el &&
        (el.isContentEditable ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          (el instanceof HTMLInputElement && !['radio', 'checkbox', 'button'].includes(el.type)));
      if (typing || document.querySelector('[role="dialog"]')) return;
      setSearch({ place: null, person: null });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [chosen, setSearch]);

  if (report.total === 0)
    return (
      <Card>
        <EmptyState title={t('origins.empty.title')} body={t('origins.empty.body')} />
      </Card>
    );

  const personName = (id: number | null) => report.people.find((p) => p.id === id)?.name ?? '';
  const chosenPlace = report.places.find((p) => p.key === filter.place) ?? null;
  const clear = () => {
    // The button that was pressed is gone: the focus goes back to the row that was chosen, or to the map.
    const row = root.current?.querySelector<HTMLElement>('[data-origins-list] button[aria-pressed="true"]');
    setSearch({ place: null, person: null });
    requestAnimationFrame(() => (row?.isConnected ? row : document.getElementById('origins-map'))?.focus());
  };
  const showing =
    filter.person !== null && chosenPlace
      ? t('origins.filtered.showingBoth', {
          person: personName(filter.person),
          place: names.place(chosenPlace),
        })
      : filter.person !== null
        ? t('origins.filtered.showing', { what: personName(filter.person) })
        : chosenPlace
          ? t('origins.filtered.showing', { what: names.place(chosenPlace) })
          : null;
  const goTo = (id: string) => {
    const el = document.getElementById(id);
    el?.scrollIntoView({ block: 'start' });
    el?.focus();
  };
  const seePairs = () => goTo('origins-pairs');
  const seeMap = () => requestAnimationFrame(() => goTo('origins-map'));
  // On a phone the map is far above the list: choosing a row brings it into view, where what is shown is said.
  const scrollToMap = () =>
    requestAnimationFrame(() => document.getElementById('origins-map')?.scrollIntoView({ block: 'start' }));

  return (
    <div ref={root} className="flex flex-col gap-6">
      {gone ? (
        <p role="status" className="flex flex-wrap items-baseline gap-x-3 text-sm">
          <span className="min-w-0 text-pretty">{t('origins.filtered.gone')}</span>
          <button
            type="button"
            onClick={() => setSearch({ place: null, person: null })}
            className="min-h-9 rounded-md font-medium text-text underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {t('origins.filtered.clear')}
          </button>
        </p>
      ) : null}
      <Hero
        report={report}
        filter={filter}
        names={names}
        personName={personName}
        chosenPlace={chosenPlace}
        onSeePairs={seePairs}
      />
      <section
        id="origins-map"
        tabIndex={-1}
        aria-label={t('origins.map.title')}
        className="rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <MapCard
          report={report}
          filter={filter}
          by={by}
          names={names}
          showing={showing}
          onClear={clear}
          onScrollToMap={scrollToMap}
          setSearch={setSearch}
        />
      </section>
      <Pairs
        report={report}
        filter={filter}
        names={names}
        personName={personName}
        setSearch={setSearch}
        onSeeMap={seeMap}
      />
      {chosenPlace ? (
        <Here report={report} filter={filter} place={chosenPlace} names={names} personName={personName} />
      ) : null}
      <Caveats dbip={!!report.geo.dbip} />
    </div>
  );
}

// -------------------------------------------------------------------- hero

type Names = ReturnType<typeof useNames>;

/** The answer: how much came from outside the home network and where from, or, once something is chosen, what that choice holds. */
function Hero({
  report,
  filter,
  names,
  personName,
  chosenPlace,
  onSeePairs,
}: {
  report: Report;
  filter: Filter;
  names: Names;
  personName: (id: number | null) => string;
  chosenPlace: ReportPlace | null;
  onSeePairs: () => void;
}) {
  const { t, i18n } = useTranslation();
  const tot = totals(report, filter);
  const all = totals(report, { place: null, person: null });
  const percent = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 0 });
  const filtered = filter.place !== null || filter.person !== null;
  const pairs = visiblePairs(report, filter);
  const pairCount = filtered ? pairs.length : report.pairsTotal;

  let big: string | null = null;
  let caption: string;
  let sentence: string | null = null;
  if (filtered) {
    big = String(tot.plays);
    const people = t('origins.people', { count: tot.people });
    if (filter.person !== null && chosenPlace)
      caption = t('origins.filtered.both', {
        person: personName(filter.person),
        place: names.place(chosenPlace),
      });
    else if (chosenPlace)
      caption = isClass(chosenPlace.level)
        ? t(`origins.classes.${chosenPlace.level}.filtered`, { people })
        : t('origins.filtered.place', { place: names.place(chosenPlace), people });
    else if (tot.places > 0)
      caption = t('origins.filtered.person', {
        person: personName(filter.person),
        places: t('origins.filtered.spread', {
          places: t('origins.placesDat', { count: tot.places }),
          countries: t('origins.countries', { count: tot.countries }),
        }),
      });
    else caption = t('origins.filtered.personNone', { person: personName(filter.person) });
    if (tot.plays === 0) caption = t('origins.filtered.nothing');
  } else {
    const share = outsideShare(tot);
    if (share === null) {
      caption = t('origins.hero.nothingKnown', { count: tot.plays });
    } else if (share.outside === 0) {
      caption = t('origins.hero.homeOnly', { count: tot.plays });
    } else {
      big = percent.format(share.outside / share.known);
      caption = t('origins.hero.outside', { count: share.known });
      // Where they came from is said under the map; without a place there is no map to say it.
      sentence = tot.placed === 0 ? t('origins.hero.noPlace') : null;
    }
  }

  const notes: ReactNode[] = [];
  if (!filtered && !report.geo.city)
    notes.push(
      <span key="db">
        {t('origins.notes.noDatabase')}{' '}
        <Link
          to="/settings"
          search={{ section: 'privacy' }}
          className="font-medium text-text underline underline-offset-2"
        >
          {t('origins.notes.setUp')}
        </Link>
      </span>,
    );
  if (!filtered && report.days > report.cityDays)
    notes.push(
      <span key="old">
        {t('origins.notes.oldPlaces', { count: report.cityDays })}{' '}
        <Link
          to="/settings"
          search={{ section: 'privacy' }}
          className="font-medium text-text underline underline-offset-2"
        >
          {t('origins.notes.oldPlacesLink')}
        </Link>
      </span>,
    );
  const noTime = report.places.reduce((s, p) => s + (p.noTimePlays ?? 0), 0);
  if (!filtered && noTime > 0)
    notes.push(<span key="noTime">{t('origins.notes.noTime', { count: noTime })}</span>);
  if (report.truncated || report.morePlaces > 0) notes.push(<span key="cut">{t('origins.notes.cut')}</span>);
  // With pairs found the note says more may exist; with none, the line above already says "none found in the plays read".
  if (!filtered && pairCount > 0 && report.pairsPartial)
    notes.push(<span key="partial">{t('origins.pairs.partial')}</span>);

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        {big !== null ? <Odometer text={big} className={BIG_NUMBER} /> : null}
        <p className={big !== null ? 'text-sm text-muted' : 'text-base font-medium text-balance'}>
          {caption}
        </p>
        {sentence ? <p className="text-base font-medium text-balance">{sentence}</p> : null}
        {pairCount > 0 ? (
          <p className="flex flex-wrap items-baseline gap-x-3 text-sm">
            <span className="min-w-0 text-pretty">{t('origins.hero.pairs', { count: pairCount })}</span>
            <button
              type="button"
              onClick={onSeePairs}
              className="min-h-9 rounded-md font-medium text-text underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
            >
              {t('origins.hero.seePairs')}
            </button>
          </p>
        ) : !filtered && all.placed > 0 ? (
          <p className="text-sm text-muted text-pretty">
            {report.pairsPartial
              ? t('origins.hero.pairsNonePartial')
              : report.pairsChecked === 0
                ? t('origins.hero.pairsNothing')
                : t('origins.hero.pairsNone')}
          </p>
        ) : null}
      </div>
      {notes.length > 0 ? (
        <ul
          className="flex flex-col gap-1 text-sm text-pretty text-muted"
          aria-label={t('origins.notes.label')}
        >
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

// --------------------------------------------------------------- map + list

function MapCard({
  report,
  filter,
  by,
  names,
  showing,
  onClear,
  onScrollToMap,
  setSearch,
}: {
  report: Report;
  filter: Filter;
  by: 'places' | 'people';
  names: Names;
  showing: string | null;
  onClear: () => void;
  onScrollToMap: () => void;
  setSearch: (next: { place?: string | null; person?: number | null; by?: 'people' | null }) => void;
}) {
  const { t } = useTranslation();
  const rows = useMemo(() => placeRows(report, filter.person), [report, filter.person]);
  const people = useMemo(() => personRows(report, filter.place), [report, filter.place]);
  const [all, setAll] = useState(false);

  // The map and the list agree on the order, so the arrow keys follow the list.
  const marks: MapMark[] = useMemo(() => {
    const out: MapMark[] = [];
    for (const r of rows) {
      const p = r.place;
      if (isClass(p.level)) continue;
      const spot = spotOfPlace(p);
      if (!spot || !p.country) continue;
      out.push({
        key: p.key,
        // A town the database named without coordinates is only known as far as its country.
        level: p.lat === null || p.lon === null ? 'country' : p.level,
        country: p.country,
        spot,
        plays: r.plays,
        label: readout(t, names, r, p),
      });
    }
    return out;
  }, [rows, names, t]);
  const noPosition = rows.filter(
    (r) => !isClass(r.place.level) && !marks.some((m) => m.key === r.place.key),
  ).length;
  const arcs: MapArc[] = useMemo(
    () =>
      visiblePairs(report, filter).map((p) => ({
        id: `${p.person}|${p.a}|${p.b}`,
        a: p.a,
        b: p.b,
        strong: filter.person !== null || report.pairs.length === 1,
      })),
    [report, filter],
  );
  // The interactive globe where the browser can draw it (WebGL), the flat map where it cannot.
  const [globe] = useState(canDrawGlobe);
  // A place under the pointer, in the list or on the map: lit in both.
  const [lit, setLit] = useState<string | null>(null);
  const globePlaces: GlobePlace[] = useMemo(() => {
    const byKey = new Map(report.places.map((p) => [p.key, p]));
    const nameOf = new Map(report.people.map((p) => [p.id, p.name]));
    const who = new Map<string, Map<number | null, number>>();
    for (const c of report.cells) {
      if (filter.person !== null && c.person !== filter.person) continue;
      const m = who.get(c.place) ?? who.set(c.place, new Map()).get(c.place)!;
      m.set(c.person, (m.get(c.person) ?? 0) + c.plays);
    }
    return marks.map((m) => {
      const p = byKey.get(m.key)!;
      return {
        key: m.key,
        level: m.level,
        country: m.country,
        point: m.level === 'country' ? null : ([m.spot.lon, m.spot.lat] as [number, number]),
        accuracyKm: p.accuracyKm,
        plays: m.plays,
        name: p.city ?? p.region ?? names.country(m.country),
        label: m.label,
        people: [...(who.get(m.key) ?? new Map<number | null, number>())]
          .map(([id, plays]) => ({ id, name: id === null ? '' : (nameOf.get(id) ?? ''), plays }))
          .sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name)),
      };
    });
  }, [marks, report, filter.person, names]);
  const hasDoubt = marks.some((m) => m.level !== 'country');
  // The shaded circle only shows where the doubt is wider than a face on the map.
  const wideDoubt = globePlaces.some((p) => p.point && (p.accuracyKm ?? 0) >= 100);
  const hasCountry = marks.some((m) => m.level === 'country');
  const [rings, setRings] = useState(false);

  const placed = rows.filter((r) => !isClass(r.place.level));
  const classes = rows.filter((r) => isClass(r.place.level));
  const max = Math.max(1, ...rows.map((r) => r.plays));
  const toggle = (key: string | null) => setSearch({ place: key });
  const pick = (key: string | null) => {
    toggle(key);
    if (key !== null && marks.length > 0 && !window.matchMedia('(min-width: 1024px)').matches)
      onScrollToMap();
  };
  const chosenPlace = report.places.find((p) => p.key === filter.place);
  const mapSelected = chosenPlace && !isClass(chosenPlace.level) ? chosenPlace.key : null;
  // Where the outside plays came from, said once, under the map; a choice has its own words in the header.
  const filtered = filter.place !== null || filter.person !== null;
  const sums = totals(report, filter);
  const share = outsideShare(sums);
  const top = placed[0];
  const summary =
    filtered || !share || share.outside === 0 || !top
      ? null
      : top.plays / share.outside > 0.5
        ? t('origins.map.mostFrom', { place: names.place(top.place) })
        : t('origins.map.spread', {
            places: t('origins.placesDat', { count: sums.places }),
            countries: t('origins.countries', { count: sums.countries }),
          });

  const placeBars = (list: typeof rows): RankedBar[] =>
    list.map((r) => ({
      key: r.place.key,
      label: names.place(r.place),
      value: r.plays,
      display: t('origins.plays', { count: r.plays }),
      caption: placeCaption(t, report, r),
    }));
  const peopleBars: RankedBar[] = people.map((p) => ({
    key: String(p.id),
    label: p.name,
    value: p.plays,
    display: t('origins.plays', { count: p.plays }),
    lead: <Avatar id={p.id} name={p.name} size={22} />,
    caption:
      p.places > 0
        ? t('origins.list.peopleCaption', {
            places: t('origins.places', { count: p.places }),
            countries: t('origins.countries', { count: p.countries }),
          }) + (p.unplaced > 0 ? ` · ${t('origins.list.peopleUnplaced', { count: p.unplaced })}` : '')
        : t('origins.list.peopleNoPlace'),
  }));

  const shownPlaced = all ? placed : placed.slice(0, FIRST);
  // A chosen place beyond the first rows stays in view.
  const chosen = placed.findIndex((r) => r.place.key === filter.place);
  const visible = chosen >= FIRST && !all ? [...shownPlaced, placed[chosen]!] : shownPlaced;
  const shownPeople = all ? peopleBars : peopleBars.slice(0, FIRST);
  const moreCount = (by === 'places' ? placed.length : peopleBars.length) - FIRST;

  return (
    <Card className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 [&>div:first-child]:mb-0">
        <SectionTitle>{t('origins.map.title')}</SectionTitle>
        {marks.length > 0 && globe ? (
          <p className="text-xs text-muted">
            <span className="pointer-coarse:hidden">{t('origins.map.hint')}</span>
            <span className="hidden pointer-coarse:inline">{t('origins.map.hintTouch')}</span>
          </p>
        ) : null}
      </div>
      {/* The live region is always there, so a change of its text is read out. */}
      <p role="status" className="sr-only">
        {showing ?? ''}
      </p>
      {showing ? (
        <p className="-mt-2 flex flex-wrap items-baseline gap-x-3 text-sm">
          <span className="min-w-0 font-medium text-pretty">{showing}</span>
          <button
            type="button"
            onClick={onClear}
            className="min-h-9 rounded-md text-muted underline underline-offset-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {t('origins.filtered.clear')}
          </button>
        </p>
      ) : null}
      <div
        className={`grid items-start gap-5 ${marks.length > 0 ? 'lg:grid-cols-[minmax(0,1fr)_24rem]' : ''}`}
      >
        {marks.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-6">
            {globe ? (
              <Suspense fallback={<Skeleton className="h-[clamp(340px,46vw,560px)] rounded-xl" />}>
                <GlobeMap
                  places={globePlaces}
                  arcs={arcs}
                  selected={mapSelected}
                  onSelect={toggle}
                  hovered={lit}
                  onHover={setLit}
                  person={filter.person}
                  label={t('origins.map.label')}
                  summary={summary}
                  failedText={t('origins.map.failed')}
                />
              </Suspense>
            ) : (
              <OriginMap
                marks={marks}
                arcs={arcs}
                selected={mapSelected}
                onSelect={toggle}
                mode="places"
                label={t('origins.map.label')}
                summary={summary}
                loadingText={t('origins.map.loading')}
                failedText={t('origins.map.failed')}
                onRings={setRings}
              />
            )}
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              {globe ? (
                <>
                  <Legend kind="face" text={t('origins.map.legend.face')} />
                  <Legend kind="glow" text={t('origins.map.legend.glow')} />
                  {wideDoubt ? <Legend kind="area" text={t('origins.map.legend.area')} /> : null}
                  {hasCountry ? <Legend kind="frame" text={t('origins.map.legend.frame')} /> : null}
                </>
              ) : (
                <>
                  {hasDoubt ? <Legend kind="dot" text={t('origins.map.legend.dot')} /> : null}
                  {rings ? <Legend kind="ring" text={t('origins.map.legend.ring')} /> : null}
                  {hasCountry ? <Legend kind="hatch" text={t('origins.map.legend.hatch')} /> : null}
                </>
              )}
              {arcs.length > 0 ? <Legend kind="arc" text={t('origins.map.legend.arc')} /> : null}
            </ul>
            {noPosition > 0 ? (
              <p className="text-sm text-muted">{t('origins.map.noPosition', { count: noPosition })}</p>
            ) : null}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-3" data-origins-list>
          <Choice
            hideLabel
            label={t('origins.list.by')}
            value={by}
            onChange={(v) => setSearch({ by: v === 'people' ? 'people' : null })}
            options={[
              ['places', t('origins.list.places')],
              ['people', t('origins.list.people')],
            ]}
          />
          {by === 'places' ? (
            <>
              {placed.length > 0 ? (
                <RankedBars
                  bars={placeBars(visible)}
                  label={t('origins.list.placesLabel')}
                  selected={filter.place}
                  onSelect={pick}
                  max={max}
                  lit={lit}
                  onLight={globe ? setLit : undefined}
                />
              ) : null}
              {classes.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <p className="px-2 text-xs text-muted">{t('origins.list.noPlace')}</p>
                  <RankedBars
                    bars={placeBars(classes)}
                    label={t('origins.list.classesLabel')}
                    selected={filter.place}
                    onSelect={pick}
                    max={max}
                  />
                </div>
              ) : null}
              {report.morePlaces > 0 ? (
                <p className="px-2 text-xs text-muted">
                  {t('origins.list.more', { count: report.morePlaces })}
                </p>
              ) : null}
            </>
          ) : (
            <RankedBars
              bars={shownPeople}
              label={t('origins.list.peopleLabel')}
              selected={filter.person === null ? null : String(filter.person)}
              onSelect={(k) => {
                setSearch({ person: k === null ? null : Number(k) });
                if (k !== null && marks.length > 0 && !window.matchMedia('(min-width: 1024px)').matches)
                  onScrollToMap();
              }}
            />
          )}
          {moreCount > 0 ? (
            <button
              type="button"
              aria-expanded={all}
              onClick={() => setAll((v) => !v)}
              className="min-h-9 self-start rounded-md px-2 text-sm font-medium text-muted underline underline-offset-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
            >
              {all ? t('origins.list.showFewer') : t('origins.list.showMore')}
            </button>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

/** What a place says about itself: how many people, and how sure the database was. */
function placeCaption(t: TFunction, report: Report, r: { place: ReportPlace; people: number }): string {
  const p = r.place;
  if (isClass(p.level)) {
    if (p.level === 'hosting') {
      const named = report.hostingNetworks
        .map((n) => n.name)
        .filter((n): n is string => !!n)
        .slice(0, 3);
      if (named.length > 0) return t('origins.classes.hosting.captionNamed', { names: named.join(', ') });
    }
    return t(`origins.classes.${p.level}.caption`);
  }
  const parts: string[] = [];
  if (r.people > 0) parts.push(t('origins.people', { count: r.people }));
  if (p.level === 'country') parts.push(t('origins.level.country'));
  else if (p.lat === null || p.lon === null) parts.push(t('origins.level.noPoint'));
  else {
    if (p.level === 'region') parts.push(t('origins.level.region'));
    if (p.accuracyKm !== null)
      parts.push(t('origins.accuracy', { km: Math.max(1, Math.round(p.accuracyKm)) }));
  }
  return parts.join(' · ');
}

/** The line under the map and the name of its button: place, plays, people, how sure. */
function readout(t: TFunction, names: Names, r: { plays: number; people: number }, p: ReportPlace): string {
  const parts = [names.place(p), t('origins.plays', { count: r.plays })];
  if (r.people > 0) parts.push(t('origins.people', { count: r.people }));
  if (p.level === 'country') parts.push(t('origins.level.country'));
  else if (p.lat === null || p.lon === null) parts.push(t('origins.level.noPoint'));
  else {
    if (p.level === 'region') parts.push(t('origins.level.region'));
    if (p.accuracyKm !== null)
      parts.push(t('origins.accuracy', { km: Math.max(1, Math.round(p.accuracyKm)) }));
  }
  return parts.join(' · ');
}

function Legend({
  kind,
  text,
}: {
  kind: 'dot' | 'ring' | 'hatch' | 'arc' | 'face' | 'glow' | 'area' | 'frame';
  text: string;
}) {
  return (
    <li className="flex items-center gap-1.5">
      <svg viewBox="0 0 20 14" className="h-3.5 w-5 shrink-0" aria-hidden>
        {kind === 'dot' ? <circle cx="10" cy="7" r="5" fill="var(--accent)" /> : null}
        {kind === 'face' ? (
          <>
            <circle cx="10" cy="7" r="6" fill="var(--surface-2)" stroke="var(--accent)" strokeWidth="1.5" />
            <circle cx="10" cy="5.6" r="1.8" fill="var(--muted)" />
            <path d="M6.6 10.6c.6-1.6 1.9-2.4 3.4-2.4s2.8.8 3.4 2.4" fill="var(--muted)" />
          </>
        ) : null}
        {kind === 'glow' ? (
          <>
            <circle cx="10" cy="7" r="6.5" fill={tint('accent', 25)} />
            <circle cx="10" cy="7" r="4" fill={tint('accent', 55)} />
            <circle cx="10" cy="7" r="1.8" fill="var(--accent)" />
          </>
        ) : null}
        {kind === 'area' ? (
          <circle cx="10" cy="7" r="6" fill={tint('accent', 22)} stroke="var(--accent)" strokeWidth="1" />
        ) : null}
        {kind === 'frame' ? (
          <circle
            cx="10"
            cy="7"
            r="5.5"
            fill="var(--surface)"
            stroke="var(--accent)"
            strokeWidth="1.5"
            strokeDasharray="2.5 2"
          />
        ) : null}
        {kind === 'ring' ? (
          <circle
            cx="10"
            cy="7"
            r="6"
            fill="none"
            stroke="var(--muted)"
            strokeWidth="1.5"
            strokeDasharray="3 3"
          />
        ) : null}
        {kind === 'hatch' ? (
          <>
            <rect x="2" y="1" width="16" height="12" rx="2" fill="var(--border)" />
            <path d="M5 13 13 1M9 13 17 1M2 10 8 1" stroke="var(--accent)" strokeWidth="1.5" />
          </>
        ) : null}
        {kind === 'arc' ? (
          <path
            d="M2 11Q10 -3 18 11"
            fill="none"
            stroke="var(--text)"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />
        ) : null}
      </svg>
      <span>{text}</span>
    </li>
  );
}

// ------------------------------------------------------------------- pairs

function Pairs({
  report,
  filter,
  names,
  personName,
  setSearch,
  onSeeMap,
}: {
  report: Report;
  filter: Filter;
  names: Names;
  personName: (id: number | null) => string;
  setSearch: (next: { place?: string | null; person?: number | null }) => void;
  onSeeMap: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const pairs = visiblePairs(report, filter);
  const filtered = filter.place !== null || filter.person !== null;
  const cut = report.pairsTotal - report.pairs.length;
  // What the choice may be hiding: pairs the answer did not list, or a search that was cut short.
  const note = filtered
    ? cut > 0
      ? t('origins.pairs.cutFiltered', { count: cut })
      : report.pairsPartial
        ? t('origins.pairs.partial')
        : null
    : cut > 0
      ? t('origins.pairs.cut', { count: cut })
      : null;
  if (pairs.length === 0)
    return filtered && note ? <p className="text-sm text-pretty text-muted">{note}</p> : null;
  const byKey = new Map(report.places.map((p) => [p.key, p]));
  const when = new Intl.DateTimeFormat(i18n.language, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  const shown = all ? pairs : pairs.slice(0, FIRST_PAIRS);
  return (
    <section
      id="origins-pairs"
      tabIndex={-1}
      aria-label={t('origins.pairs.list')}
      className="rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <Card className="flex flex-col gap-3">
        <SectionTitle>{t('origins.pairs.title')}</SectionTitle>
        <p className="-mt-2 max-w-3xl text-sm text-pretty text-muted">{t('origins.pairs.intro')}</p>
        <ul className="flex flex-col divide-y divide-border">
          {shown.map((p) => {
            const a = byKey.get(p.a);
            const b = byKey.get(p.b);
            const on = filter.person === p.person;
            return (
              <li
                key={`${p.person}|${p.a}|${p.b}`}
                className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-6"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-sm font-medium text-pretty">
                    {t('origins.pairs.row', {
                      name: personName(p.person),
                      a: a ? names.place(a) : p.a,
                      b: b ? names.place(b) : p.b,
                    })}
                  </p>
                  <p className="text-sm text-pretty text-muted">
                    {t('origins.pairs.detail', {
                      km: new Intl.NumberFormat(i18n.language).format(p.apartKm),
                      duration: nb(formatDuration(p.overlapMs / 1000)),
                      when: when.format(new Date(p.at)),
                    })}
                    {p.overlaps > 1 ? ` ${t('origins.pairs.repeat', { count: p.overlaps })}` : ''}
                  </p>
                </div>
                <Button
                  aria-pressed={on}
                  className="shrink-0 self-start"
                  onClick={() => {
                    setSearch({ person: on ? null : p.person, place: null });
                    // The map is above: it follows the choice, so the page goes there and says what it shows.
                    if (!on) onSeeMap();
                  }}
                >
                  {t('origins.pairs.show')}
                </Button>
              </li>
            );
          })}
        </ul>
        {pairs.length > FIRST_PAIRS ? (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
            className="min-h-9 self-start rounded-md text-sm font-medium text-muted underline underline-offset-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
          >
            {all ? t('origins.pairs.showFewer') : t('origins.pairs.showMore')}
          </button>
        ) : null}
        {note ? <p className="text-sm text-pretty text-muted">{note}</p> : null}
      </Card>
    </section>
  );
}

// -------------------------------------------------------------- plays here

function Here({
  report,
  filter,
  place,
  names,
  personName,
}: {
  report: Report;
  filter: Filter;
  place: ReportPlace;
  names: Names;
  personName: (id: number | null) => string;
}) {
  const { t, i18n } = useTranslation();
  const [more, setMore] = useState(false);
  const q = useQuery({
    queryKey: ['streamsOriginsPlays', report.days, place.key, filter.person],
    queryFn: () =>
      api<{ plays: PlayHere[] }>(
        `/api/streams/origins/plays?days=${report.days}&place=${encodeURIComponent(place.key)}&limit=12${
          filter.person !== null ? `&person=${filter.person}` : ''
        }`,
      ),
    staleTime: 60_000,
  });
  const failed = useLoadError(q);
  const when = new Intl.DateTimeFormat(i18n.language, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  const plays = q.data?.plays ?? [];
  const shown = more ? plays : plays.slice(0, PLAYS_HERE - 3);
  const title =
    filter.person !== null
      ? t('origins.here.titlePerson', { person: personName(filter.person), place: names.place(place) })
      : t('origins.here.title', { place: names.place(place) });
  return (
    <Card className="flex flex-col gap-3">
      <SectionTitle>{title}</SectionTitle>
      {failed.error && !q.data ? (
        <InlineError
          message={t('origins.errors.here')}
          onRetry={() => void q.refetch()}
          busy={failed.retrying}
        />
      ) : !q.data ? (
        <Skeleton className="h-24" />
      ) : plays.length === 0 ? (
        <p className="text-sm text-muted">{t('origins.here.empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border" aria-label={t('origins.here.list')}>
          {shown.map((p) => (
            <li key={p.id} className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0">
              <p className="min-w-0 text-sm font-medium text-pretty">
                {p.title}
                {p.subtitle ? <span className="font-normal text-muted"> · {p.subtitle}</span> : null}
              </p>
              <p className="text-sm text-pretty text-muted">
                {t('origins.here.detail', {
                  person: p.person?.name || t('origins.here.unknownPerson'),
                  when: when.format(new Date(p.startedAt)),
                  player: p.client ?? t('origins.here.unknownPlayer'),
                })}
                {p.network ? ` · ${t('origins.here.network', { name: p.network })}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
      {plays.length > PLAYS_HERE - 3 ? (
        <button
          type="button"
          aria-expanded={more}
          onClick={() => setMore((v) => !v)}
          className="min-h-9 self-start rounded-md text-sm font-medium text-muted underline underline-offset-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-11"
        >
          {more ? t('origins.pairs.showFewer') : t('origins.pairs.showMore')}
        </button>
      ) : null}
    </Card>
  );
}

// ----------------------------------------------------------------- caveats

function Caveats({ dbip }: { dbip: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      <Disclosure title={t('origins.caveats.title')}>
        <ul className="flex max-w-3xl list-disc flex-col gap-2 pl-5 text-sm text-pretty">
          <li>{t('origins.caveats.where')}</li>
          <li>{t('origins.caveats.classes')}</li>
          <li>
            {t('origins.caveats.pairs', {
              km: PAIR_LIMITS.minApartKm,
              minutes: PAIR_LIMITS.minOverlapMs / 60_000,
            })}
          </li>
          <li>{t('origins.caveats.map')}</li>
        </ul>
      </Disclosure>
      {dbip ? <DbipCredit /> : null}
    </>
  );
}
