/**
 * Hunt: substring and pattern search over the raw log lines, one bounded slice
 * at a time. The same engine runs in two places:
 *  - live, on the NOC box, reading the daily files (hunt/files.ts)
 *  - in the archive, in the visitor's browser, reading prebuilt blocks
 *    (hunt/blocks.ts)
 * so it uses nothing that only one of them has.
 *
 * - Each call reads at most `scanBudget` bytes and returns a cursor to carry on
 *   from, so a big search streams in and never has to finish in one go.
 * - Cursors name a day, not a file, so one survives the collector compressing
 *   that day halfway through a hunt. Offsets count uncompressed bytes.
 * - Newest first is the default. A source that can read a day backwards gives
 *   that day's newest lines first. One that can't (a gzip file) gives the
 *   newest day first, and that day's lines oldest first.
 */

export type LogDay = {
  /** File name offered for download. */
  name: string;
  /** "fortios-2030-05-17" */
  stem: string;
  /** Size of that file. */
  bytes: number;
  gz: boolean;
  /** Uncompressed size when known. Needed to read backwards. */
  rawBytes?: number;
};

/**
 * One line, or a stretch the source already knows cannot match (text null).
 * `start` and `end` are uncompressed byte offsets, and both are safe places to
 * resume from.
 */
export type Piece = { text: string | null; start: number; end: number };

export interface LogSource {
  days(): Promise<LogDay[]>;
  canReverse(day: LogDay): boolean;
  /** Lines from `from` up to `to`. `needle` is lower case, for skipping. */
  forward(day: LogDay, from: number, to: number, needle: string): AsyncGenerator<Piece>;
  /** Lines before `before`, newest first. */
  reverse(day: LogDay, before: number, needle: string): AsyncGenerator<Piece>;
}

export type HuntParams = {
  q?: string;
  mode?: string;
  not?: string;
  file?: string;
  cursor?: string;
  limit?: number;
  order?: string;
  /**
   * Live tail. Without a cursor: no matches, only a cursor parked at the end
   * of the newest day. With one: only what was appended since, and always a
   * fresh cursor.
   */
  tail?: boolean;
};

export type HuntMatch = { file: string; text: string };
export type HuntPage = {
  matches: HuntMatch[];
  cursor: string | null;
  done: boolean;
  scanned_bytes: number;
  matched: number;
  file: string | null;
  total_bytes: number;
  order: "newest" | "oldest";
};
export type HuntResult = { error: string } | HuntPage;

export type HuntLimits = { scanBudget: number; timeBudgetMs: number };
export const SERVER_LIMITS: HuntLimits = {
  scanBudget: 192 * 1024 * 1024,
  timeBudgetMs: 9_000,
};
/** Small slices, so the page shows progress and "stop" works at once. */
export const BROWSER_LIMITS: HuntLimits = {
  scanBudget: 32 * 1024 * 1024,
  timeBudgetMs: 4_000,
};

const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 100;
const MAX_LINE_CHARS = 4096;
const MAX_PATTERN = 256;
const CHECK_EVERY = 5_000;

/**
 * `not` drops a line even when the main pattern hits, which is how you cut the
 * loud stuff out of an otherwise useful search. Null means a bad pattern.
 */
export function makeMatcher(
  q: string,
  mode: string,
  not: string,
): ((line: string) => boolean) | null {
  if (q.length > MAX_PATTERN || not.length > MAX_PATTERN) return null;
  let hit: (line: string) => boolean;
  if (!q) {
    hit = () => true;
  } else if (mode === "regex") {
    try {
      const re = new RegExp(q, "i");
      hit = (l) => re.test(l);
    } catch {
      return null;
    }
  } else {
    const needle = q.toLowerCase();
    hit = (l) => l.toLowerCase().includes(needle);
  }
  if (!not) return hit;
  const drop = not.toLowerCase();
  return (l) => hit(l) && !l.toLowerCase().includes(drop);
}

type Cursor = { f: string; o: number; d?: "b" };

export function encodeCursor(c: Cursor): string {
  return btoa(JSON.stringify(c)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeCursor(raw: string): Cursor | null {
  try {
    const v = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof v.f === "string" && Number.isFinite(v.o) && v.o >= 0) return v;
  } catch {}
  return null;
}

const clip = (s: string) =>
  s.length > MAX_LINE_CHARS ? `${s.slice(0, MAX_LINE_CHARS)}\u2026` : s;
const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

export async function hunt(
  source: LogSource,
  params: HuntParams,
  limits: HuntLimits = SERVER_LIMITS,
): Promise<HuntResult> {
  const mode = params.mode ?? "plain";
  const matcher = makeMatcher(params.q ?? "", mode, params.not ?? "");
  if (!matcher) return { error: "invalid or too-long pattern" };
  const needle = mode === "regex" ? "" : (params.q ?? "").toLowerCase();
  const limit = Math.min(
    Math.max(1, Math.floor(params.limit ?? DEFAULT_LIMIT)),
    MAX_LIMIT,
  );
  // The page says desc/asc, the command line reads better as newest/oldest.
  const rawOrder = params.tail ? "oldest" : (params.order ?? "newest").toLowerCase();
  const desc = rawOrder !== "oldest" && rawOrder !== "asc";

  let days = await source.days();
  const totalBytes = days.reduce((a, f) => a + f.bytes, 0);
  if (params.file && params.file !== "all") {
    days = days.filter((f) => f.stem === params.file);
    if (days.length === 0) return { error: "unknown file" };
  }
  if (desc) days = days.slice().reverse();

  const matches: HuntMatch[] = [];
  let scanned = 0;
  const result = (cursor: Cursor | null, file: string | null, done = cursor === null): HuntPage => ({
    matches,
    cursor: cursor ? encodeCursor(cursor) : null,
    done,
    scanned_bytes: scanned,
    matched: matches.length,
    file,
    total_bytes: totalBytes,
    order: desc ? "newest" : "oldest",
  });
  if (days.length === 0) return result(null, null);

  if (params.tail && !params.cursor) {
    const newest = days[days.length - 1];
    return result({ f: newest.stem, o: newest.gz ? 0 : newest.bytes }, newest.stem, false);
  }

  let first = 0;
  let resume: Cursor | null = null;
  if (params.cursor) {
    const c = decodeCursor(params.cursor);
    if (!c) return { error: "bad cursor" };
    first = days.findIndex((f) => (desc ? f.stem <= c.f : f.stem >= c.f));
    if (first === -1) return result(null, null);
    if (days[first].stem === c.f) resume = c;
  }

  /** Where the next call starts once day `i` is finished. */
  const nextDay = (i: number): Cursor | null => {
    const n = days[i + 1];
    if (!n) return null;
    return desc && source.canReverse(n)
      ? { f: n.stem, o: n.rawBytes ?? n.bytes, d: "b" }
      : { f: n.stem, o: 0 };
  };

  const t0 = Date.now();
  let tail: Cursor | null = null;
  for (let i = first; i < days.length; i++) {
    const day = days[i];
    const from = i === first ? resume : null;
    // A backward cursor whose day was compressed since then falls through to a
    // forward read of the part that is left.
    const backwards =
      source.canReverse(day) && (from ? from.d === "b" : desc);
    const pieces = backwards
      ? source.reverse(day, from ? from.o : (day.rawBytes ?? day.bytes), needle)
      : source.forward(
          day,
          from && from.d !== "b" ? from.o : 0,
          from?.d === "b" ? from.o : Infinity,
          needle,
        );
    const here = (p: Piece): Cursor | null =>
      backwards
        ? p.start > 0
          ? { f: day.stem, o: p.start, d: "b" }
          : nextDay(i)
        : { f: day.stem, o: p.end };

    let sinceCheck = 0;
    tail = { f: day.stem, o: from && from.d !== "b" ? from.o : 0 };
    for await (const p of pieces) {
      scanned += p.end - p.start;
      if (!backwards) tail = { f: day.stem, o: p.end };
      if (p.text !== null && matcher(p.text)) {
        matches.push({ file: day.stem, text: clip(p.text) });
        if (matches.length >= limit) return result(here(p), day.stem);
      }
      if (p.text === null || ++sinceCheck >= CHECK_EVERY) {
        sinceCheck = 0;
        if (scanned >= limits.scanBudget || Date.now() - t0 > limits.timeBudgetMs)
          return result(here(p), day.stem);
        await breathe();
      }
    }
  }

  const last = days[days.length - 1].stem;
  return params.tail && tail ? result(tail, last, false) : result(null, last);
}
