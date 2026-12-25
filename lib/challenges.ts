/** Rules of the scavenger hunt, used by the page and by the score check. */
import { hunt } from "../event/challenges";
import type { Challenge, Wave } from "./challenge-types";

export const WAVES: Wave[] = hunt.waves;
export const ALL: Challenge[] = WAVES.flatMap((w) => w.challenges);
export const BY_ID = new Map(ALL.map((c) => [c.id, c] as const));
export const TOTAL_POINTS = ALL.reduce((s, c) => s + c.points, 0);

const sum = (ids: Iterable<string>) =>
  [...ids].reduce((s, id) => s + (BY_ID.get(id)?.points ?? 0), 0);
export const pointsFor = sum;

/** True once `solved` holds every challenge the locked wave waits for. */
export function opens(wave: Wave, solved: ReadonlySet<string>): boolean {
  if (wave.opensAfterWave === undefined) return true;
  return WAVES.filter((w) => w.n <= wave.opensAfterWave!)
    .flatMap((w) => w.challenges)
    .every((c) => solved.has(c.id));
}

/** Waves open to everyone, because at least one player on the board opened them. */
export function openWaves(players: Iterable<ReadonlySet<string>>): Set<number> {
  const open = new Set(WAVES.filter((w) => w.opensAfterWave === undefined).map((w) => w.n));
  for (const solved of players)
    for (const w of WAVES) if (!open.has(w.n) && opens(w, solved)) open.add(w.n);
  return open;
}

/** Drops ids that don't exist, repeats, and ids from waves that are still closed. */
export function countable(ids: unknown, boardOpen: ReadonlySet<number>): string[] {
  const claimed = new Set(
    (Array.isArray(ids) ? ids : []).filter(
      (id): id is string => typeof id === "string" && BY_ID.has(id),
    ),
  );
  return WAVES.filter((w) => boardOpen.has(w.n) || opens(w, claimed))
    .flatMap((w) => w.challenges)
    .filter((c) => claimed.has(c.id))
    .map((c) => c.id);
}

export const normalizeAnswer = (s: string) =>
  s.trim().toLowerCase().replace(/^["']+|["']+$/g, "");
