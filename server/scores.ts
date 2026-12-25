/** Leaderboard rules. Where rows are kept is up to the ScoreStore. */
import { ALL, BY_ID, TOTAL_POINTS, countable, normalizeAnswer, openWaves, pointsFor } from "../lib/challenges";

export type ScoreRow = { handle: string; points: number; solved: number; ids: string[]; ts: string; owner: string | null };
export interface ScoreStore {
  all(): Promise<ScoreRow[]>;
  /** Saves the row if the handle is new or scored lower before. */
  keepBest(row: ScoreRow): Promise<void>;
}

const MAX_HANDLE = 40;
/** A full board takes no new names, and never drops one that is on it. */
export const MAX_ROWS = 500;
const MAX_ANSWER = 200;

/** The same statements work on the live site's SQLite and the archive's D1. */
export const ALL_SQL = "SELECT handle, points, solved, ids, ts, owner FROM scores";
export const KEEP_BEST_SQL = `INSERT INTO scores (handle, points, solved, ids, ts, owner) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT (handle) DO UPDATE SET points = excluded.points, solved = excluded.solved, ids = excluded.ids, ts = excluded.ts, owner = excluded.owner
  WHERE excluded.points > scores.points AND (scores.owner IS NULL OR scores.owner = excluded.owner)`;
export type StoredRow = Omit<ScoreRow, "ids"> & { ids: string };
export const fromRow = (r: StoredRow): ScoreRow => ({ ...r, ids: JSON.parse(r.ids) });

/** Null when nothing printable is left. */
export function cleanHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw
    .slice(0, 200)
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}<>]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...s].slice(0, MAX_HANDLE).join("") || null;
}

const openFor = (rows: ScoreRow[]) => openWaves(rows.map((r) => new Set(r.ids)));

export function leaderboard(rows: ScoreRow[]) {
  const solves: Record<string, number> = {};
  for (const r of rows) for (const id of r.ids) solves[id] = (solves[id] ?? 0) + 1;
  return {
    top: rows
      .map(({ handle, points, solved, ts }) => ({ handle, points, solved, ts }))
      .sort((a, b) => b.points - a.points || a.ts.localeCompare(b.ts)),
    players: rows.length,
    challenge_solves: solves,
    open_waves: [...openFor(rows)],
    board_challenges: ALL.length,
    board_points: TOTAL_POINTS,
  };
}

const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** The ids whose answer is right. The page checks too, but anyone can skip the page. */
async function proven(answers: unknown): Promise<string[]> {
  if (!answers || typeof answers !== "object") return [];
  const right = await Promise.all(
    Object.entries(answers).slice(0, ALL.length).map(async ([id, a]) => {
      const c = BY_ID.get(id);
      if (!c || typeof a !== "string" || a.length > MAX_ANSWER) return null;
      return c.hashes.includes(await sha256(normalizeAnswer(a))) ? id : null;
    }),
  );
  return right.filter((id): id is string => id !== null);
}

/** `token` is a random string the player's browser keeps. Only its hash is stored. */
export async function claim(
  store: ScoreStore,
  rawHandle: unknown,
  answers: unknown,
  token: unknown,
): Promise<{ error: string } | { success: true; points: number; solved: number }> {
  const handle = cleanHandle(rawHandle);
  if (!handle) return { error: "Pick a handle first." };
  if (typeof token !== "string" || token.length < 16 || token.length > 100) return { error: "Reload the page and try again." };
  const rows = await store.all();
  const ids = countable(await proven(answers), openFor(rows));
  if (ids.length === 0) return { error: "Solve at least one open challenge first." };
  const owner = await sha256(token);
  const mine = rows.find((r) => r.handle === handle);
  if (mine?.owner && mine.owner !== owner) return { error: "That handle is taken. Pick another one." };
  if (!mine && rows.length >= MAX_ROWS) return { error: "The board is full." };
  const points = pointsFor(ids);
  await store.keepBest({ handle, points, solved: ids.length, ids, ts: new Date().toISOString(), owner });
  return { success: true, points, solved: ids.length };
}
