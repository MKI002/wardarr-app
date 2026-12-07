// Which column of a file is which field. A file's own header names rarely match Wardarr's, so a name is matched
// the way a person would read it: case, spaces, hyphens, underscores and accents do not matter, and the usual
// other words for a field are known. A person can also say it outright, and that always wins.
import { IMPORT_COLUMNS, type ImportColumn } from './play.js';

/** What a person chose: the header (or key) of the file to read each field from; '' says "this field is not in the file". */
export type ColumnChoice = Partial<Record<ImportColumn, string>>;

const norm = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const WORDS: Record<ImportColumn, string[]> = {
  started_at: [
    'time',
    'date',
    'datetime',
    'timestamp',
    'start',
    'started',
    'starttime',
    'startdate',
    'watched',
    'watchedat',
    'watchdate',
    'playedat',
    'dateplayed',
    'viewedat',
    'lastplayed',
    'datecreated',
    'createdat',
    'when',
    'datum',
    'zeit',
    'zeitpunkt',
  ],
  user: [
    'username',
    'account',
    'accountname',
    'viewer',
    'watcher',
    'person',
    'profile',
    'benutzer',
    'nutzer',
  ],
  title: ['name', 'itemname', 'itemtitle', 'medianame', 'mediatitle', 'fulltitle', 'movie', 'titel'],
  type: ['mediatype', 'itemtype', 'kind', 'category'],
  show: ['series', 'seriesname', 'showname', 'tvshow', 'grandparenttitle', 'serie'],
  season: ['seasonnumber', 'seasonno', 'seasonnum', 'parentindex', 'staffel'],
  episode: ['episodenumber', 'episodeno', 'episodenum', 'folge'],
  year: ['releaseyear', 'jahr'],
  played_seconds: [
    'seconds',
    'playseconds',
    'watchseconds',
    'watchedseconds',
    'playtime',
    'playedtime',
    'watchtime',
    'watchedtime',
    'timewatched',
    'playduration',
    'playbackduration',
  ],
  duration_seconds: ['duration', 'length', 'runtime', 'itemduration', 'totalseconds', 'dauer'],
  device: ['devicename', 'client', 'clientname', 'player', 'playername', 'platform', 'gerat'],
  app: ['application', 'appname', 'clientapp'],
  library: ['libraryname', 'section', 'librarysection', 'bibliothek'],
  item_id: [],
  delivery: ['playmethod', 'playbackmethod', 'playbacktype'],
  imdb: ['imdbid'],
  tmdb: ['tmdbid'],
  tvdb: ['tvdbid'],
  mbid: ['musicbrainzid'],
};

const ALIAS = new Map<string, ImportColumn>();
for (const field of IMPORT_COLUMNS) for (const w of WORDS[field]) if (!ALIAS.has(w)) ALIAS.set(w, field);

/**
 * For each name of a header, the field it holds or null. First what the person chose, then names that are the
 * field's own name (in any case or spelling), then the other words for it. A name serves one field and a field
 * has one name: the first that fits.
 */
export function matchColumns(
  names: readonly string[],
  chosen: ColumnChoice = {},
): Array<ImportColumn | null> {
  const out: Array<ImportColumn | null> = names.map(() => null);
  const have = new Set<ImportColumn>();
  const clean = names.map((n) => (n.charCodeAt(0) === 0xfeff ? n.slice(1) : n).trim());
  for (const field of IMPORT_COLUMNS) {
    const want = chosen[field];
    if (want === undefined) continue;
    have.add(field);
    const i = want === '' ? -1 : clean.findIndex((n, k) => out[k] === null && n === want);
    if (i >= 0) out[i] = field;
  }
  const normal = clean.map(norm);
  for (const pass of ['own', 'alias'] as const) {
    normal.forEach((n, i) => {
      if (out[i] !== null || n === '') return;
      const field = pass === 'own' ? IMPORT_COLUMNS.find((f) => norm(f) === n) : ALIAS.get(n);
      // An id means something only on the server it came from: it is taken only when the file says it is exactly that.
      if (field === 'item_id' && clean[i]!.toLowerCase() !== 'item_id') return;
      if (field && !have.has(field)) {
        out[i] = field;
        have.add(field);
      }
    });
  }
  return out;
}

/** The fields every play needs. */
export const REQUIRED_COLUMNS = ['started_at', 'user', 'title'] as const;
