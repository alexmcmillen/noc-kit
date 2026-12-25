import { describe, expect, test } from "bun:test";
import { hunt } from "../event/challenges";
import { ALL, WAVES, countable, normalizeAnswer, openWaves, pointsFor } from "../lib/challenges";
import { issue, leadingZeroBits, redeem } from "../server/pow";
import { MAX_ROWS, claim as claimWith, cleanHandle, leaderboard, type ScoreRow, type ScoreStore } from "../server/scores";

const idsOf = (n: number) => WAVES.find((w) => w.n === n)!.challenges.map((c) => c.id);
/** Test data has no answers in it, so each challenge gets one here. */
const answer = (id: string) => `answer to ${id}`;
for (const c of ALL) c.hashes.push(new Bun.CryptoHasher("sha256").update(answer(c.id)).digest("hex"));
const answersTo = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, answer(id)]));
const TOKEN = "0123456789abcdef0123";
const claim = (s: ScoreStore, handle: unknown, ids: string[], token: unknown = TOKEN) => claimWith(s, handle, answersTo(ids), token);
const locked = WAVES.find((w) => w.opensAfterWave !== undefined);

test("every challenge is complete, and no id is used twice", () => {
  expect(new Set(ALL.map((c) => c.id)).size).toBe(ALL.length);
  for (const c of ALL) {
    expect(c.points).toBeGreaterThan(0);
    expect(c.hashes.length).toBeGreaterThan(0);
    for (const h of c.hashes) expect(h).toMatch(/^[0-9a-f]{64}$/);
  }
  for (const w of hunt.waves) for (const id of Object.keys(w.banners ?? {})) expect(w.challenges.map((c) => c.id)).toContain(id);
});
test("answers forgive case, quotes and spaces", () => {
  expect(normalizeAnswer('  "Patchbay-Core" ')).toBe("patchbay-core");
});

function memory(): ScoreStore & { rows: Map<string, ScoreRow> } {
  const rows = new Map<string, ScoreRow>();
  return {
    rows,
    all: async () => [...rows.values()],
    keepBest: async (r) => void ((rows.get(r.handle)?.points ?? -1) < r.points && rows.set(r.handle, r)),
  };
}
describe("claiming a score", () => {
  test("only right answers count", async () => {
    const s = memory();
    const [a, b, c] = idsOf(WAVES[0].n);
    const sent = { [a]: ` "${answer(a).toUpperCase()}" `, [b]: answer(b), [c]: "a guess", c9999: "x", __proto__: answer(c) };
    expect(await claimWith(s, "ada", sent, TOKEN)).toEqual({ success: true, points: pointsFor([a, b]), solved: 2 });
    for (const junk of [[a, b], null, "x", { [a]: 7 }, { [a]: true }]) expect(await claimWith(s, "bob", junk, TOKEN)).toHaveProperty("error");
  });
  test("a handle belongs to the browser that took it", async () => {
    const s = memory();
    const [a, b] = idsOf(WAVES[0].n);
    await claim(s, "ada", [a]);
    expect(await claim(s, "ada", [a, b], "another browser's token")).toEqual({ error: "That handle is taken. Pick another one." });
    expect(await claim(s, "ada", [a, b])).toMatchObject({ solved: 2 });
    expect(await claim(s, "eve", [a], "short")).toHaveProperty("error");
    expect(JSON.stringify(leaderboard(await s.all()))).not.toContain(s.rows.get("ada")!.owner!);
  });
  test("a full board keeps everyone who is on it", async () => {
    const s = memory();
    const [a, b] = idsOf(WAVES[0].n);
    await claim(s, "ada", [a]);
    for (let i = 1; i < MAX_ROWS; i++) s.rows.set(`x${i}`, { handle: `x${i}`, points: 999, solved: 1, ids: [a], ts: "", owner: null });
    expect(await claim(s, "new", [a, b])).toEqual({ error: "The board is full." });
    expect(await claim(s, "ada", [a, b])).toMatchObject({ solved: 2 });
    expect(s.rows.size).toBe(MAX_ROWS);
  });
  test("a lower score never replaces a higher one", async () => {
    const s = memory();
    const [a, b] = idsOf(WAVES[0].n);
    await claim(s, "ada", [a, b]);
    await claim(s, "ada", [a]);
    expect(s.rows.get("ada")!.solved).toBe(2);
  });
  test("nothing solved, or no handle, is refused", async () => {
    expect(await claim(memory(), "ada", [])).toHaveProperty("error");
    expect(await claim(memory(), " \u0000<> ", idsOf(WAVES[0].n))).toHaveProperty("error");
  });
  test.if(Boolean(locked))("a locked wave counts once one player opened it", async () => {
    const s = memory();
    const before = WAVES.filter((w) => w.n <= locked!.opensAfterWave!).flatMap((w) => idsOf(w.n));
    const late = idsOf(locked!.n);
    expect(countable(late, openWaves([]))).toEqual([]);
    await claim(s, "first", before);
    expect(leaderboard(await s.all()).open_waves).toContain(locked!.n);
    expect(await claim(s, "second", late)).toMatchObject({ solved: late.length });
  });
  test("handles are cleaned and cut", () => {
    expect(cleanHandle("  a<script>\n b ")).toBe("ascript b");
    expect([...cleanHandle("🦀".repeat(99))!].length).toBe(40);
    expect(cleanHandle(42)).toBeNull();
  });
});

describe("proof of work", () => {
  const SECRET = "a secret for the tests, 32+ chars";
  const once = () => {
    const seen = new Set<string>();
    return async (id: string) => !seen.has(id) && Boolean(seen.add(id));
  };
  async function solve(challenge: string, bits: number) {
    for (let n = 0; ; n++) {
      const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(challenge + n)));
      if (leadingZeroBits(h) >= bits) return String(n);
    }
  }
  test("a solved challenge works once", async () => {
    const spend = once();
    const { challenge } = await issue(SECRET, 6);
    const nonce = await solve(challenge, 6);
    expect(await redeem(SECRET, challenge, nonce, spend)).toBeNull();
    expect(await redeem(SECRET, challenge, nonce, spend)).toBe("Challenge already used.");
  });
  test("wrong secret, easier difficulty, late, unsolved and junk are refused", async () => {
    const { challenge } = await issue(SECRET, 12);
    const nonce = await solve(challenge, 12);
    const spend = once();
    expect(await redeem(`${SECRET}x`, challenge, nonce, spend)).toBe("Invalid challenge.");
    expect(await redeem(SECRET, challenge.replace(".12.", ".1."), nonce, spend)).toBe("Invalid challenge.");
    expect(await redeem(SECRET, challenge, nonce, spend, Date.now() + 6 * 60_000)).toContain("expired");
    let bad = 0;
    while (leadingZeroBits(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(challenge + bad)))) >= 12) bad++;
    expect(await redeem(SECRET, challenge, String(bad), spend)).toBe("Invalid solution.");
    for (const junk of [undefined, 5, "", "a.b", {}]) expect(await redeem(SECRET, junk, "1", spend)).not.toBeNull();
  });
});
