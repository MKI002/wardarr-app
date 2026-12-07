// Command palette (⌘K / Ctrl K / "/"): jump to any page, settings section,
// connected service, open issue or indexer by typing a few letters.
import * as RadixDialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type IssueView } from '../../lib/api';
import { tm } from '../../lib/i18n';
import type { InsightsReport } from '../../lib/insights';
import { useSession } from '../../lib/session';
import { useInstances } from '../InstanceForm';
import { ServiceLogo } from '../ServiceLogo';
import { useReturnFocus } from '../Dialog';
import { useCalm } from '../charts';
import { focusPageTitle, useNavPath } from './HubTabs';
import { NavIcon, hubLabelKey, hubsFor, pathOf } from './model';

type Kind = 'pages' | 'settings' | 'services' | 'issues' | 'indexers' | 'discover';

const TIME_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

interface Entry {
  key: string;
  kind: Kind;
  label: string;
  hint?: string;
  icon: { tab: string } | { adapter: string; name: string };
  /** Extra words that should find this entry, in both languages. */
  words: string;
  /** Other names that count like the label: a page's own name and its address. */
  names?: string[];
  /** The page that is open right now. */
  current?: boolean;
  /** The heading it sits under before anything is typed, and its name there. */
  group: string;
  short: string;
  go: () => void;
}

/** Words people type for a page besides its name. */
const SYNONYMS: Record<string, string> = {
  overview: 'home start dashboard übersicht',
  issues: 'problems alerts errors health downloader sabnzbd qbittorrent probleme warnungen fehler',
  map: 'stack map topology graph services stack-karte dienste',
  discover: 'tmdb trending popular entdecken',
  requests: 'seerr overseerr jellyseerr anfragen wünsche',
  library:
    'plex jellyfin emby streams watching watched plays history statistics stats overview bibliothek wiedergabe gesehen statistik verlauf',
  catalog:
    'catalog duplicates duplicate stale unwatched unused never played abandoned unfinished disk space free delete cleanup titles movies series katalog doppelt doppelte ungenutzt ungesehen nie gesehen abgebrochen aufräumen speicher platz filme serien',
  people:
    'people viewers viewer accounts identities merge link who watches users jellyfin emby seerr personen zuschauer konten identitäten zusammenführen verknüpfen wer schaut',
  devices:
    'devices device clients client players player tv phone tablet browser app converts converting transcode transcoding cpu health bad new shared hevc h264 geräte gerät clients wiedergabegeräte fernseher handy umwandeln umgewandelt neu geteilt',
  signals:
    'signals shared sharing account sharing misuse suspicious travel impossible travel two places at once streams devices churn vpn hosting dormant inactive expected rule rules detection auffälligkeiten teilen geteilt konto missbrauch verdächtig reise zwei orte gleichzeitig vpn inaktiv erwartet regel regeln erkennung',
  automations:
    'automations automation rules rule when then trigger action actions tell me notify message player end stream stop automatically watch only dry run test limits cooldown template automatisierung automatisierungen regel regeln wenn dann auslöser aktion benachrichtigen nachricht stream beenden automatisch nur beobachten vorlage grenzen',
  quality:
    'quality score custom formats perfect file codec audio hdr language subtitles qualität punkte sprache untertitel',
  calendar: 'ical upcoming releases kalender termine discover entdecken',
  cleaner: 'queue cleaner stuck stalled warteschlange hängend',
  hunting: 'hunting search missing upgrades find suche fehlend',
  // Formerly Library › Transcoding.
  tdarr:
    'tdarr transcode transcoding encode convert hevc x265 nodes workers umwandeln konvertieren transkodierung library bibliothek space saved platz speicher gespart',
  // Which formats and players make a media server convert streams while people watch.
  convertedStreams:
    'converted converting transcode transcoding hevc h264 codec client device subtitles burned tone mapping hdr cpu gpu playback umgewandelt umwandlung transkodierung wiedergabe geraet gerät untertitel stream streams',
  gatekeeper:
    'gatekeeper malware virus fake exe blocklist extensions file types torwache dateiendungen sperren schutz',
  trash: 'trash guides profiles custom formats profile',
  now: 'now playing live streams sessions watching who viewers converted transcode buffering message end stop kick läuft gerade jetzt zuschauer wiedergabe umgewandelt puffert nachricht beenden',
  delivery:
    'delivery bandwidth bitrate upload uplink headroom capacity peak busiest concurrent streams data moved gigabytes home outside lan wan watching jellyfin plex emby bandbreite hochladen kapazität spitze ausgelastet gleichzeitig datenmenge übertragung übertragen zuhause draußen schauen geschwindigkeit',
  origins:
    'origins where from map places location country town city geo ip vpn hosting home network outside two places herkunft woher karte orte standort land stadt ort heimnetz außerhalb zwei orte',
  liveTv:
    'live tv television channels channel tuner tuners dvr epg guide hdhomerun iptv watching tuned concurrent fernsehen fernseher sender tv programm aufnahme gleichzeitig',
  music:
    'music listening artists artist albums album tracks track songs song playlist sessions repeat discovery new hours musik hören künstler alben titel lieder wiedergabeliste hörsitzungen wiederholung neu entdecken',

  history:
    'history import past plays watch history switch migrate csv file jsonl backup restore rollback undo duplicates verlauf importieren import früher alte wiedergaben datei zurücknehmen wechsel umzug',
  indexers: 'prowlarr jackett indexer',
  indexerInsights: 'indexer analysis analyse insights compare score history verlauf vergleich prowlarr',
  indexerPriorities: 'priority priorities watchdog order prioritäten reihenfolge prowlarr',
  storage: 'storage disk space free full speicher platz festplatte platte voll',
  backups: 'backup restore retention sicherung wiederherstellen',
  privacy:
    'ip address addresses location geoip geolite mmdb asn vpn retention datenschutz adresse standort ort aufbewahrung',
  apiKeys:
    'api keys token tokens key access scripts dashboard integration openapi rest read only schlüssel zugriff skripte schnittstelle',
  apiReference:
    'api reference docs documentation endpoints openapi curl fields scopes errors referenz dokumentation schnittstelle endpunkte felder fehler',
  settings: 'preferences options einstellungen',
  instances: 'services connections instances dienste verbindungen instanzen',
  users: 'accounts roles benutzer konten',
  notifications: 'discord ntfy gotify telegram email webhook benachrichtigungen',
  appearance: 'theme dark light language motion design sprache dunkel hell farbe animation',
};

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');

/** Higher is better; 0 means no match. Every typed word has to match somewhere. */
function score(e: Entry, query: string): number {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const names = [e.label, ...(e.names ?? [])].map(fold);
  const extra = fold(`${e.hint ?? ''} ${e.words}`).split(/[\s-]+/);
  let total = 0;
  for (const w of words) {
    if (names.some((n) => n.startsWith(w))) total += 4;
    else if (names.some((n) => n.split(/[\s-]+/).some((part) => part.startsWith(w)))) total += 3;
    else if (names.some((n) => n.includes(w))) total += 2;
    else if (extra.some((part) => part.startsWith(w))) total += 1;
    else return 0;
  }
  // A page named exactly ("tdarr", "storage") is what was meant: ahead of a connection or
  // an issue that only shares the word.
  const whole = words.join(' ');
  if (e.kind === 'pages' && names.some((n) => n === whole)) total += 2;
  return total;
}

export function CommandPalette({
  open,
  onOpenChange,
  tabs,
  pathname: address,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tabs: string[];
  pathname: string;
}) {
  const pathname = useNavPath(address);
  const { t } = useTranslation();
  const calm = useCalm();
  const returnFocus = useReturnFocus(open);
  // A new key per opening, so a palette reopened while it closes starts empty.
  const [round, setRound] = useState(0);
  const [seen, setSeen] = useState(open);
  if (open !== seen) {
    setSeen(open);
    if (open) setRound(round + 1);
  }
  // After jumping to a page, focus lands on its title instead of going back to the opener.
  const jumped = useRef(false);
  const closeFocus = (e: Event) => {
    if (!jumped.current) return returnFocus(e);
    jumped.current = false;
    e.preventDefault();
    focusPageTitle();
  };
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <RadixDialog.Portal forceMount>
            <RadixDialog.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]"
                initial={calm ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={calm ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0 }}
                transition={{ duration: 0.12 }}
              />
            </RadixDialog.Overlay>
            <RadixDialog.Content
              asChild
              forceMount
              aria-describedby={undefined}
              onCloseAutoFocus={closeFocus}
            >
              <motion.div
                key={round}
                data-palette
                className="fixed inset-x-3 top-[12dvh] z-50 mx-auto flex max-h-[70dvh] max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl"
                initial={calm ? false : { opacity: 0, y: -6, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={
                  calm
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, scale: 0.985, transition: { duration: 0.1, ease: 'easeIn' } }
                }
                transition={{ type: 'tween', duration: 0.15, ease: [0.2, 0.8, 0.2, 1] }}
              >
                <RadixDialog.Title className="sr-only">{t('ui.palette.title')}</RadixDialog.Title>
                <PaletteBody
                  tabs={tabs}
                  pathname={pathname}
                  close={() => onOpenChange(false)}
                  onJump={() => {
                    jumped.current = true;
                  }}
                />
              </motion.div>
            </RadixDialog.Content>
          </RadixDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RadixDialog.Root>
  );
}

function PaletteBody({
  tabs,
  pathname,
  close,
  onJump,
}: {
  tabs: string[];
  pathname: string;
  close: () => void;
  onJump: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { me } = useSession();
  const isAdmin = me.role === 'admin';
  const instances = useInstances();
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  // Picked with the arrows or the pointer since the last keystroke.
  const [chosen, setChosen] = useState(false);
  const listId = useId();
  const searching = query.trim() !== '';
  // Issues and indexers are found by name once something is typed; the same data (and cache)
  // as their pages, loaded only for a search.
  const issues = useQuery({
    queryKey: ['issues', 'all'],
    queryFn: () => api<IssueView[]>('/api/issues?status=all'),
    enabled: searching && tabs.includes('issues'),
    staleTime: 60_000,
  });
  const indexers = useQuery({
    queryKey: ['indexerInsights', '30d'],
    queryFn: () => api<InsightsReport>(`/api/indexer-insights?range=30d&tz=${encodeURIComponent(TIME_ZONE)}`),
    enabled: searching && tabs.includes('indexers'),
    staleTime: 5 * 60_000,
  });

  const entries = useMemo<Entry[]>(() => {
    const go = (fn: () => Promise<void>) => () => {
      onJump();
      close();
      void fn();
    };
    // In sidebar order; a page of a place with several pages carries the place's name.
    const pages: Entry[] = hubsFor(tabs).flatMap((hub) =>
      hub.tabs.map((id) => {
        const page = t(`ui.tabs.${id}`);
        const place = t(hubLabelKey(hub.id));
        return {
          key: `page:${id}`,
          kind: 'pages' as const,
          label: hub.tabs.length > 1 ? `${place} › ${page}` : place,
          group: place,
          short: hub.tabs.length > 1 ? page : place,
          icon: { tab: hub.tabs.length > 1 ? id : hub.id },
          words: `${id} ${page} ${SYNONYMS[id] ?? ''}`,
          names: [page, id],
          current: pathOf(id) === pathname,
          go: go(() => navigate({ to: pathOf(id) })),
        };
      }),
    );
    // Pause while streaming is a view of Delivery, and is found by its own name and its words.
    if (tabs.includes('delivery'))
      pages.push({
        key: 'page:delivery:pause',
        kind: 'pages',
        label: `${t(hubLabelKey('watching'))} › ${t('delivery.view.pause')}`,
        group: t(hubLabelKey('watching')),
        short: t('delivery.view.pause'),
        icon: { tab: 'delivery' },
        words:
          'pause stream streaming throttle speed limit hold downloads playback sabnzbd tdarr drosseln wiedergabe streamen',
        names: [t('delivery.view.pause'), 'stream pause'],
        go: go(() => navigate({ to: '/delivery', search: { view: 'pause' } })),
      });
    const sections = (
      isAdmin
        ? ([
            'instances',
            'users',
            'notifications',
            'backups',
            'privacy',
            'apiKeys',
            'apiReference',
            'appearance',
          ] as const)
        : (['appearance'] as const)
    ).map<Entry>((s) => ({
      key: `settings:${s}`,
      kind: 'settings',
      // Named with their place, like the pages: "Settings › Users".
      label: `${t('ui.tabs.settings')} › ${s === 'backups' ? t('backups.title') : t(`ui.settings.${s}`)}`,
      group: t('ui.tabs.settings'),
      short: s === 'backups' ? t('backups.title') : t(`ui.settings.${s}`),
      icon: { tab: s === 'instances' ? 'service' : s },
      words: `settings ${SYNONYMS[s] ?? ''}`,
      go: go(() => navigate({ to: '/settings', search: { section: s } })),
    }));
    const services: Entry[] = isAdmin
      ? (instances.data ?? []).map((i) => ({
          key: `service:${i.id}`,
          kind: 'services',
          label: i.name,
          // A connection opens its page in Settings, not its spot on the Service map.
          hint: t('ui.palette.connectionHint'),
          group: t('ui.palette.groups.services'),
          short: i.name,
          icon: { adapter: i.adapter, name: i.name },
          words: `${i.adapter} ${i.baseUrl}`,
          go: go(() => navigate({ to: '/settings/instances/$id', params: { id: i.id } })),
        }))
      : [];
    const open: Entry[] = (issues.data ?? [])
      .filter((i) => i.status === 'open')
      .map((i) => ({
        key: `issue:${i.fingerprint}`,
        kind: 'issues',
        label: tm(t, i.group.title),
        hint: t('ui.palette.issueHint'),
        group: t('ui.palette.groups.issues'),
        short: tm(t, i.group.title),
        icon: { tab: 'issues' },
        words: `${tm(t, i.group.affected)} ${i.group.instances.map((x) => x.name).join(' ')}`,
        go: go(() =>
          navigate({
            to: '/issues',
            search: { focus: i.fingerprint, view: i.muted ? 'muted' : undefined },
          }),
        ),
      }));
    const trackers: Entry[] = (indexers.data?.trackers ?? [])
      .filter((r) => r.present)
      .map((r) => ({
        key: `indexer:${r.key}`,
        kind: 'indexers',
        label: r.name,
        hint: t('ui.palette.indexerHint'),
        group: t('ui.palette.groups.indexers'),
        short: r.name,
        icon: { tab: 'indexers' },
        words: `indexer ${r.prowlarr?.instanceName ?? ''}`,
        go: go(() => navigate({ to: '/indexers', search: { indexer: r.key } })),
      }));
    return [...pages, ...sections, ...services, ...open, ...trackers];
  }, [tabs, pathname, isAdmin, instances.data, issues.data, indexers.data, t, navigate, close, onJump]);

  const searchDiscover = () => {
    onJump();
    close();
    void navigate({ to: '/discover', search: { q: query.trim() } });
  };

  const results = useMemo(() => {
    // Before a search: the pages, settings and connections. Issues and indexers only answer a search.
    if (!query.trim()) return entries.filter((e) => e.kind !== 'issues' && e.kind !== 'indexers');
    const found = entries
      .map((e, i) => ({ e, s: score(e, query), i }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((r) => r.e);
    // Titles are not pages: a search for one in Discover is always the last offer, never ahead of
    // a page, issue or indexer that matches.
    return tabs.includes('discover')
      ? [
          ...found,
          {
            key: 'discover-search',
            kind: 'discover' as const,
            label: t('ui.palette.searchDiscover', { query: query.trim() }),
            group: '',
            short: '',
            icon: { tab: 'discover' },
            words: '',
            go: searchDiscover,
          },
        ]
      : found;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- searchDiscover reads the same query
  }, [entries, query, tabs, t]);

  // Nothing matched: the Discover search is offered, not picked, so Enter does not jump to an
  // empty search by accident; an arrow key or the pointer picks it.
  const matched = results.filter((r) => r.kind !== 'discover').length;
  const active =
    searching && matched === 0 && !chosen ? -1 : Math.min(cursor, Math.max(results.length - 1, 0));
  const activeKey = active === -1 ? undefined : results[active]?.key;
  const optionId = (key: string) => `${listId}-${key.replace(/[^a-z0-9-]/gi, '_')}`;

  const move = (to: number) => {
    const n = Math.max(results.length, 1);
    const next = ((to % n) + n) % n;
    setCursor(next);
    setChosen(true);
    const key = results[next]?.key;
    if (key) document.getElementById(optionId(key))?.scrollIntoView({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(active + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(active - 1);
    } else if (e.key === 'Home' && e.ctrlKey) {
      e.preventDefault();
      move(0);
    } else if (e.key === 'End' && e.ctrlKey) {
      e.preventDefault();
      move(results.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      results[active]?.go();
    }
  };

  // Before anything is typed, the list is grouped under its places, settings
  // and connections, each named once; a search lists the best matches with
  // their full names instead.
  const grouped = [...new Set(results.map((r) => r.group))].map((group) => ({
    kind: group,
    items: results.filter((r) => r.group === group),
  }));
  const flat = searching ? results : grouped.flatMap((g) => g.items);
  // Keyboard order must follow what is on screen.
  const visualIndex = new Map(flat.map((e, i) => [e.key, i]));

  return (
    <>
      <div className="flex items-center gap-3 border-b border-border px-4">
        <NavIcon id="search" className="size-5 text-muted" />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
            setChosen(false);
          }}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeKey ? optionId(activeKey) : undefined}
          aria-autocomplete="list"
          aria-label={t('ui.palette.title')}
          placeholder={t('ui.palette.placeholder')}
          className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted"
          // The open palette is the focus; a ring around its only field would just add noise.
          style={{ outline: 'none' }}
        />
        <kbd className="rounded-md border border-border px-1.5 font-sans text-[11px] leading-5 text-muted pointer-coarse:hidden">
          Esc
        </kbd>
        <RadixDialog.Close
          className="-mr-2 hidden size-11 items-center justify-center rounded-lg text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:flex"
          aria-label={t('ui.common.close')}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden
          >
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </RadixDialog.Close>
      </div>
      <ul id={listId} role="listbox" aria-label={t('ui.palette.title')} className="overflow-y-auto p-2">
        {searching && matched === 0 ? (
          <li className="px-3 py-6 text-center text-sm text-muted" role="presentation">
            {t('ui.palette.empty', { query })}
          </li>
        ) : null}
        {(searching ? [{ kind: null, items: flat }] : grouped).map((g) => {
          // A place with one page needs no heading over itself ("Calendar › Calendar"):
          // a hairline sets it apart from the place above instead.
          const single = !!g.kind && g.items.length === 1 && g.items[0]!.short === g.kind;
          return (
            <li
              key={g.kind ?? 'results'}
              role="presentation"
              className={single ? 'mt-1 border-t border-border pt-1' : ''}
            >
              {g.kind && !single ? (
                <div className="px-3 pt-2 pb-1 text-xs font-medium text-muted" aria-hidden>
                  {g.kind}
                </div>
              ) : null}
              <ul role="group" aria-label={g.kind ?? undefined}>
                {g.items.map((e) => {
                  const index = visualIndex.get(e.key) ?? 0;
                  const selected = index === active;
                  return (
                    <li
                      key={e.key}
                      id={optionId(e.key)}
                      role="option"
                      aria-selected={selected}
                      onMouseMove={() => {
                        setCursor(index);
                        setChosen(true);
                      }}
                      onClick={e.go}
                      aria-current={e.current ? 'page' : undefined}
                      // The Discover search is set apart by a rule: the last offer, not a match.
                      className={`relative flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-3 py-1.5 text-sm pointer-coarse:min-h-11 ${selected ? 'bg-surface-2 text-text' : 'text-text'} ${e.kind === 'discover' && matched > 0 ? 'mt-1 before:absolute before:inset-x-3 before:-top-0.5 before:h-px before:bg-border' : ''}`}
                    >
                      <span
                        className={`flex size-6 shrink-0 items-center justify-center ${selected ? 'text-accent' : 'text-muted'}`}
                      >
                        {'tab' in e.icon ? (
                          <NavIcon id={e.icon.tab} className="size-[18px]" />
                        ) : (
                          <ServiceLogo adapter={e.icon.adapter} name={e.icon.name} size={18} />
                        )}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {searching ? e.label : e.short}
                      </span>
                      {e.current ? (
                        <span className="shrink-0 text-xs text-muted">{t('ui.palette.here')}</span>
                      ) : e.hint && searching ? (
                        <span className="shrink-0 text-xs text-muted">{e.hint}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-4 border-t border-border px-4 py-2 text-[11px] text-muted pointer-coarse:hidden">
        <span>
          <kbd className="font-sans">↑↓</kbd> {t('ui.palette.move')}
        </span>
        <span>
          <kbd className="font-sans">↵</kbd> {t('ui.palette.open')}
        </span>
      </div>
    </>
  );
}
