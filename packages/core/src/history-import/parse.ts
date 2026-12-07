// Reading an import file as a stream: CSV or JSON Lines, one play per row. Memory stays bounded whatever the file
// holds (a field is cut at MAX_FIELD, a JSON line at MAX_LINE), parsing is one pass over the characters, and
// nothing in the file is ever run or used as a path.
import { matchColumns, REQUIRED_COLUMNS, type ColumnChoice } from './columns.js';
import type { ImportColumn } from './play.js';

/** A byte order mark at the start of a file is not part of the first name. */
const unBom = (v: string): string => (v.charCodeAt(0) === 0xfeff ? v.slice(1) : v);

/** Longest field kept; a longer one marks its row as cut, so one huge cell cannot fill memory. */
export const MAX_FIELD = 2_000;
/** Longest JSON line read. */
export const MAX_LINE = 64 * 1024;
/** Most columns a row may have. */
const MAX_COLUMNS = 64;

/** One row of the file as the known columns, trimmed; or why it could not be read. */
export type RawRow =
  | { line: number; values: Partial<Record<ImportColumn, string>> }
  | { line: number; skip: 'tooLong' | 'notJson' };

/** The file as a whole cannot be read: say why in one word. */
export class ImportFormatError extends Error {
  constructor(
    readonly code:
      'empty' | 'jsonArray' | 'nestedJson' | 'notText' | 'missingColumns' | 'tooManyUsers' | 'tooMany',
    readonly detail?: string[],
  ) {
    super(code);
  }
}

/** What the reader is told, and what it reports back. */
export interface ReadOptions {
  /** Which header (or key) to read each field from; what is not said is found by name. */
  columns?: ColumnChoice;
  /** Called once with the names the file uses (header of a CSV; keys of its first rows for JSON Lines). */
  onHeader?: (info: { format: 'csv' | 'jsonl'; headers: string[] }) => void;
}

/** Rows of JSON Lines looked at before the keys are held to be the file's columns. */
const SETTLE_ROWS = 50;

/** The delimiter a spreadsheet used: the most frequent of comma, semicolon and tab in the first line, outside quotes. */
function delimiterOf(head: string): string {
  const n: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (let i = 0; i < head.length; i++) {
    const c = head[i]!;
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) break;
    else if (!quoted && c in n) n[c]!++;
  }
  return n[';']! > n[',']! && n[';']! >= n['\t']! ? ';' : n['\t']! > n[',']! ? '\t' : ',';
}

/** An incremental CSV reader: text in, rows out, in the order of the file. */
class CsvReader {
  private fields: string[] = [];
  private field = '';
  private inQuotes = false;
  /** A quote was seen inside quotes: the next character says whether it was an escaped quote or the end. */
  private quoteSeen = false;
  private over = false;
  private skipLF = false;
  private line = 1;
  private startLine = 1;
  private delimiter: string | null = null;
  header: Array<ImportColumn | null> | undefined;
  names: string[] | undefined;
  readonly out: RawRow[] = [];

  constructor(private readonly columns: ColumnChoice) {}

  get ready(): boolean {
    return this.header !== undefined;
  }

  get found(): Set<ImportColumn> {
    return new Set(this.header?.filter((f): f is ImportColumn => f !== null));
  }

  push(text: string): void {
    if (this.delimiter === null) this.delimiter = delimiterOf(text.slice(0, 4096));
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (this.skipLF) {
        this.skipLF = false;
        if (c === '\n') continue;
      }
      if (this.quoteSeen) {
        this.quoteSeen = false;
        if (c === '"') {
          this.add('"');
          continue;
        }
        this.inQuotes = false;
      }
      if (this.inQuotes) {
        if (c === '"') this.quoteSeen = true;
        else {
          if (c === '\n') this.line++;
          this.add(c);
        }
        continue;
      }
      if (c === '"' && this.field === '') this.inQuotes = true;
      else if (c === this.delimiter) this.endField();
      else if (c === '\n' || c === '\r') {
        if (c === '\r') this.skipLF = true;
        this.line++;
        this.endRecord();
      } else this.add(c);
    }
  }

  end(): void {
    if (this.quoteSeen) this.inQuotes = false;
    if (this.field !== '' || this.fields.length) this.endRecord();
  }

  private add(c: string): void {
    if (this.field.length < MAX_FIELD) this.field += c;
    else this.over = true;
  }

  private endField(): void {
    if (this.fields.length < MAX_COLUMNS) this.fields.push(this.field);
    this.field = '';
  }

  private endRecord(): void {
    this.endField();
    const fields = this.fields;
    const line = this.startLine;
    this.fields = [];
    this.startLine = this.line;
    const over = this.over;
    this.over = false;
    // A blank line is no row.
    if (fields.length === 1 && fields[0] === '' && !over) return;
    if (this.header === undefined) {
      // The first row names the columns; a name that is no field of ours is ignored.
      this.names = fields.map((f) => unBom(f).trim());
      this.header = matchColumns(this.names, this.columns);
      return;
    }
    if (over) {
      this.out.push({ line, skip: 'tooLong' });
      return;
    }
    const values: Partial<Record<ImportColumn, string>> = {};
    for (let i = 0; i < fields.length && i < this.header.length; i++) {
      const name = this.header[i];
      if (name && values[name] === undefined) values[name] = fields[i]!.trim();
    }
    this.out.push({ line, values });
  }
}

/** An incremental JSON Lines reader: one object per line. */
class LinesReader {
  private buf = '';
  private over = false;
  private line = 1;
  private keys = new Set<string>();
  private matched = new Set<ImportColumn>();
  private signature = '';
  private map: Array<ImportColumn | null> = [];
  private rows = 0;
  private nested = false;
  private lead: boolean | null = null;
  private bad = 0;
  readonly out: RawRow[] = [];

  constructor(private readonly columns: ColumnChoice) {}

  /** The first object holds objects or arrays, or the file does not open with a JSON line: one document, not a play a line. */
  get isNested(): boolean {
    return this.nested || this.lead === true;
  }

  /** Lines that were no JSON object before any row was read. */
  get malformedBeforeRows(): number {
    return this.rows === 0 ? this.bad : 0;
  }

  get ready(): boolean {
    return this.rows >= SETTLE_ROWS;
  }

  get names(): string[] | undefined {
    return this.rows > 0 ? [...this.keys] : undefined;
  }

  get found(): Set<ImportColumn> {
    return this.matched;
  }

  push(text: string): void {
    let start = 0;
    for (;;) {
      const nl = text.indexOf('\n', start);
      if (nl < 0) break;
      this.take(text.slice(start, nl));
      this.finish();
      start = nl + 1;
    }
    this.take(text.slice(start));
  }

  end(): void {
    if (this.buf.trim() !== '' || this.over) this.finish();
  }

  private take(piece: string): void {
    if (this.buf.length + piece.length > MAX_LINE) {
      this.over = true;
      this.buf = '';
    } else if (!this.over) this.buf += piece;
  }

  private finish(): void {
    const line = this.line++;
    const text = this.buf.trim();
    const over = this.over;
    this.buf = '';
    this.over = false;
    if (over) {
      this.bad++;
      this.out.push({ line, skip: 'tooLong' });
      return;
    }
    if (text === '') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.bad++;
      this.lead ??= true;
      this.out.push({ line, skip: 'notJson' });
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.out.push({ line, skip: 'notJson' });
      return;
    }
    const values: Partial<Record<ImportColumn, string>> = {};
    const own = parsed as Record<string, unknown>;
    const names = Object.keys(own).slice(0, MAX_COLUMNS);
    // Rows of one file mostly have the same keys, so the match is made once for each set of keys.
    const signature = names.join('\u0000');
    if (signature !== this.signature) {
      this.signature = signature;
      this.map = matchColumns(names, this.columns);
    }
    this.lead ??= false;
    this.rows++;
    names.forEach((name, i) => {
      if (this.keys.size < MAX_COLUMNS) this.keys.add(name);
      if (this.rows === 1 && own[name] !== null && typeof own[name] === 'object') this.nested = true;
      const field = this.map[i];
      if (!field) return;
      const v = own[name];
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        values[field] = String(v).trim().slice(0, MAX_FIELD);
        this.matched.add(field);
      }
    });
    this.out.push({ line, values });
  }
}

/** The share of the characters that are the mark of a byte that was no UTF-8. */
function brokenShare(text: string): number {
  let broken = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 0xfffd) broken++;
  return text.length === 0 ? 0 : broken / text.length;
}

/**
 * Reads the rows of an upload as it arrives. The format is told from the first character of the content,
 * never from a name: `{` is JSON Lines, anything else is CSV; a JSON array is refused with a hint. The file
 * must have a column for `started_at`, `user` and `title` (found by name, or as `options.columns` says).
 * Throws `ImportFormatError` when the file as a whole cannot be read; a row that cannot be read is yielded
 * with its reason, so nothing is dropped silently.
 */
export async function* readRows(
  chunks: AsyncIterable<Uint8Array | string>,
  options: ReadOptions = {},
): AsyncGenerator<RawRow> {
  const decoder = new TextDecoder('utf-8');
  let reader: CsvReader | LinesReader | null = null;
  let announced = false;
  let checked = false;
  // Once the columns are known: tell who wants to know, and refuse a file that has no way to say who, what and when.
  const check = (r: CsvReader | LinesReader, final: boolean): void => {
    if (checked || !(r.ready || final) || !r.names) return;
    if (!announced) {
      announced = true;
      options.onHeader?.({ format: r instanceof CsvReader ? 'csv' : 'jsonl', headers: r.names });
    }
    checked = true;
    const missing = REQUIRED_COLUMNS.filter((n) => !r.found.has(n));
    // One document with lists inside (and no play a line) is a shape of its own, not columns to pick from.
    if (missing.length && r instanceof LinesReader && r.isNested) throw new ImportFormatError('nestedJson');
    if (missing.length) throw new ImportFormatError('missingColumns', [...missing]);
  };
  const flush = function* (r: CsvReader | LinesReader, final: boolean): Generator<RawRow> {
    check(r, final);
    for (const row of r.out) yield row;
    r.out.length = 0;
  };
  for await (const chunk of chunks) {
    // A file of text has no zero bytes, and almost no byte that is no UTF-8: anything else is not a file of plays.
    if (typeof chunk !== 'string' && chunk.includes(0)) throw new ImportFormatError('notText');
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (text === '') continue;
    if (!reader) {
      const first = unBom(text).trimStart();
      if (first === '') continue;
      if (typeof chunk !== 'string' && brokenShare(text) > 0.02) throw new ImportFormatError('notText');
      if (first.startsWith('[')) throw new ImportFormatError('jsonArray');
      const columns = options.columns ?? {};
      reader = first.startsWith('{') ? new LinesReader(columns) : new CsvReader(columns);
    }
    reader.push(text);
    yield* flush(reader, false);
  }
  if (!reader) throw new ImportFormatError('empty');
  const rest = decoder.decode();
  if (rest) reader.push(rest);
  reader.end();
  if (reader instanceof CsvReader && reader.header === undefined) throw new ImportFormatError('empty');
  // A document spread over many lines: every line of it is a piece of JSON, none a play.
  if (reader instanceof LinesReader && reader.names === undefined && reader.malformedBeforeRows > 0)
    throw new ImportFormatError('nestedJson');
  yield* flush(reader, true);
}
