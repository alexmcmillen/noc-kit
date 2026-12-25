import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { blocksOf } from "../archive/build";
import { blockSource, type BlockManifest } from "../hunt/blocks";
import { hunt, type HuntLimits, type HuntParams, type LogSource } from "../hunt/engine";
import { fileSource, listDays } from "../hunt/files";

const dir = mkdtempSync(join(tmpdir(), "hunt-"));
afterAll(() => rmSync(dir, { recursive: true }));

const line = (d: number, i: number) =>
  `<133>date=2030-05-${d} n=${d}-${i} ${i % 7 === 0 ? 'action="deny"' : 'action="close"'} host="h${i % 13}.example" ${"x".repeat(i % 50)} é`;
const day = (d: number, n: number) => Array.from({ length: n }, (_, i) => line(d, i));
const DAYS: Array<[string, string[], boolean]> = [
  ["fortios-2030-05-17", day(17, 900), true],
  ["fortios-2030-05-18", day(18, 1500), false],
  ["fortios-2030-05-19", day(19, 40), false],
];

let blocks: LogSource;
const files = fileSource(dir);
beforeAll(async () => {
  const manifest: BlockManifest = { version: 1, days: [] };
  const store = new Map<string, Uint8Array>();
  for (const [stem, lines, gz] of DAYS) {
    const raw = Buffer.from(lines.join("\n") + "\n");
    writeFileSync(join(dir, `${stem}.log${gz ? ".gz" : ""}`), gz ? gzipSync(raw) : raw);
    const list: Array<{ file: string; start: number; end: number; bytes: number }> = [];
    for await (const b of blocksOf((async function* () { for (let i = 0; i < raw.length; i += 777) yield raw.subarray(i, i + 777); })(), 5000)) {
      const file = `${stem}/${list.length}`;
      store.set(file, gzipSync(b.data));
      list.push({ file, start: b.start, end: b.end, bytes: 0 });
    }
    expect(list.length).toBeGreaterThan(0);
    expect(list.at(-1)!.end).toBe(raw.length);
    manifest.days.push({ ...listDays(dir).find((d) => d.stem === stem)!, rawBytes: raw.length, blocks: list });
  }
  blocks = blockSource(manifest, async (f) => store.get(f)!);
});

async function all(src: LogSource, p: HuntParams, limits?: HuntLimits) {
  const out: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 5000; i++) {
    const r = await hunt(src, { ...p, cursor }, limits);
    if ("error" in r) throw new Error(r.error);
    out.push(...r.matches.map((m) => m.text));
    if (r.done || !r.cursor) return out;
    cursor = r.cursor;
  }
  throw new Error("never finished");
}
const every = DAYS.flatMap(([, l]) => l);
const denied = every.filter((l) => l.includes('action="deny"'));

for (const [name, src] of [["files", () => files], ["blocks", () => blocks]] as const)
  describe(`hunt over ${name}`, () => {
    test("oldest first finds every match in order, whatever the page size", async () => {
      for (const limit of [1, 7, 500])
        expect(await all(src(), { q: 'ACTION="deny"', order: "oldest", limit })).toEqual(denied);
    });
    test("newest first finds the same lines once each", async () => {
      const got = await all(src(), { q: 'action="deny"', limit: 9 });
      expect(got[0]).toContain("n=19-35");
      expect([...got].sort()).toEqual([...denied].sort());
    });
    test("tiny budgets still get to the end", async () => {
      const limits = { scanBudget: 1, timeBudgetMs: 1e9 };
      expect((await all(src(), { q: "h3.example" }, limits)).length).toBe(
        every.filter((l) => l.includes("h3.example")).length,
      );
    });
    test("regex, not and one day", async () => {
      expect(await all(src(), { q: "n=18-1\\d ", mode: "regex", not: "deny", order: "oldest" })).toEqual(
        DAYS[1][1].filter((l) => /n=18-1\d /.test(l) && !l.includes("deny")),
      );
      expect((await all(src(), { file: "fortios-2030-05-19" })).length).toBe(40);
      expect(await hunt(src(), { file: "../../etc/passwd" })).toEqual({ error: "unknown file" });
    });
    test("bad input is an error, not a crash", async () => {
      expect(await hunt(src(), { q: "(", mode: "regex" })).toHaveProperty("error");
      expect(await hunt(src(), { q: "x".repeat(300) })).toHaveProperty("error");
      expect(await hunt(src(), { cursor: "%%%" })).toEqual({ error: "bad cursor" });
    });
    test("nothing found is an empty, finished answer", async () => {
      expect(await all(src(), { q: "no such thing" })).toEqual([]);
    });
  });

test("blocks read a day backwards, newest line first", async () => {
  const got = await all(blocks, { limit: 100 });
  expect(got).toEqual(every.slice().reverse());
});

test("tail starts at the end and returns only what was added", async () => {
  const path = join(dir, "fortios-2030-05-20.log");
  writeFileSync(path, "old\n");
  const parked = await hunt(files, { tail: true });
  if ("error" in parked) throw new Error();
  expect(parked.matches).toEqual([]);
  writeFileSync(path, "old\nnew one\nhalf a li");
  const next = await hunt(files, { tail: true, cursor: parked.cursor! });
  if ("error" in next) throw new Error();
  expect(next.matches.map((m) => m.text)).toEqual(["new one"]);
  rmSync(path);
});

test("a cursor survives its day being compressed halfway through", async () => {
  const [stem, lines] = ["fortios-2030-05-16", day(16, 300)];
  const raw = lines.join("\n") + "\n";
  writeFileSync(join(dir, `${stem}.log`), raw);
  const first = await hunt(files, { file: stem, limit: 100 });
  if ("error" in first) throw new Error();
  writeFileSync(join(dir, `${stem}.log.gz`), gzipSync(raw));
  rmSync(join(dir, `${stem}.log`));
  const got = first.matches.map((m) => m.text);
  let cursor = first.cursor;
  while (cursor) {
    const r = await hunt(files, { file: stem, cursor });
    if ("error" in r) throw new Error(r.error);
    got.push(...r.matches.map((m) => m.text));
    cursor = r.cursor;
  }
  expect([...new Set(got)].sort()).toEqual([...lines].sort());
  rmSync(join(dir, `${stem}.log.gz`));
});
