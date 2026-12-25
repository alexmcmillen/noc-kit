/** Leaderboard rules. Where rows are kept is up to the ScoreStore. */
import { ALL, TOTAL_POINTS, countable, openWaves, pointsFor } from "../lib/challenges";

export type ScoreRow = { handle: string; points: number; solved: number; ids: string[]; ts: string };
export interface ScoreStore {
  all(): Promise<ScoreRow[]>;
  /** Saves the row if the handle is new or scored lower before. */
  keepBest(row: ScoreRow): Promise<void>;
}

const MAX_HANDLE = 40;
const MAX_ROWS = 500;

/** The same statements work on the live site's SQLite and the archive's D1. */
export const ALL_SQL = "SELECT handle, points, solved, ids, ts FROM scores";
export const KEEP_BEST_SQL = `INSERT INTO scores (handle, points, solved, ids, ts) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (handle) DO UPDATE SET points = excluded.points, solved = excluded.solved, ids = excluded.ids, ts = excluded.ts
  WHERE excluded.points > scores.points`;
export const TRIM_SQL = `DELETE FROM scores WHERE handle IN
  (SELECT handle FROM scores ORDER BY points DESC, ts LIMIT -1 OFFSET ${MAX_ROWS})`;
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

export async function claim(
  store: ScoreStore,
  rawHandle: unknown,
  solved: unknown,
): Promise<{ error: string } | { success: true; points: number; solved: number }> {
  const handle = cleanHandle(rawHandle);
  if (!handle) return { error: "Pick a handle first." };
  const ids = countable(solved, openFor(await store.all()));
  if (ids.length === 0) return { error: "Solve at least one open challenge first." };
  const points = pointsFor(ids);
  await store.keepBest({ handle, points, solved: ids.length, ids, ts: new Date().toISOString() });
  return { success: true, points, solved: ids.length };
}
