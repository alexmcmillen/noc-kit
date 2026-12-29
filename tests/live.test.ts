/** Starts the real live server on the sample conference. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/paths";
import { leadingZeroBits } from "../server/pow";

const data = mkdtempSync(join(tmpdir(), "live-"));
const env = { ...process.env, NOC_DATA: data, NOC_LOGS: join(data, "logs"), NOC_OFFLINE: "1", PORT: String(41_000 + (process.pid % 20_000)), HOST: "127.0.0.1", POW_BITS: "4" };
const base = `http://127.0.0.1:${env.PORT}`;
let server: ReturnType<typeof Bun.spawn>;
const run = async (...a: string[]) => expect(await Bun.spawn(["bun", ...a], { cwd: ROOT, env, stdout: "ignore" }).exited).toBe(0);
const json = async (p: string) => (await fetch(base + p)).json() as Promise<any>;

beforeAll(async () => {
  await run("sample/generate.ts");
  await Promise.all([run("analyzer/analyze.ts", "--final"), run("analyzer/schedule-stats.ts", "--final")]);
  await run("analyzer/movements.ts");
  server = Bun.spawn(["bun", "server/live.ts"], { cwd: ROOT, env, stdout: "ignore", stderr: "inherit" });
  for (let i = 0; i < 100; i++) {
    if (await fetch(base).catch(() => null)) return;
    await Bun.sleep(100);
  }
  throw new Error("server did not start");
}, 60_000);
afterAll(async () => {
  server?.kill();
  await server?.exited;
  rmSync(data, { recursive: true });
});

test("dashboard numbers, schedule and findings", async () => {
  expect((await json("/api/telemetry")).conference_final).toBe(true);
  expect((await json("/api/schedule-stats")).events).toHaveLength(13);
  expect((await json("/api/shame")).entries.length).toBeGreaterThan(0);
});
test("search, and paging on from a cursor", async () => {
  const one = await json("/api/hunt?q=perf-stats&limit=3");
  const two = await json(`/api/hunt?q=perf-stats&limit=3&cursor=${one.cursor}`);
  expect(one.matches).toHaveLength(3);
  expect(two.matches).toHaveLength(3);
  expect(two.matches[0].text).not.toBe(one.matches[2].text);
});
/** Slow on every line. Bun 1.5 sees through nested repeats like (a+)+ and answers those at once. */
const ENDLESS = ".*.*.*.*#$";
test("a pattern that never ends is stopped, and the site keeps answering", async () => {
  const slow = fetch(`${base}/api/hunt?mode=regex&q=${encodeURIComponent(ENDLESS)}`);
  expect((await fetch(`${base}/api/telemetry`)).status).toBe(200);
  expect((await slow).status).toBe(400);
}, 25_000);
test("log downloads, whole and in part", async () => {
  const [name] = readdirSync(env.NOC_LOGS);
  const whole = new Uint8Array(await (await fetch(`${base}/api/logs/${name}`)).arrayBuffer());
  const part = await fetch(`${base}/api/logs/${name}`, { headers: { Range: "bytes=10-19" } });
  expect(part.status).toBe(206);
  expect(new Uint8Array(await part.arrayBuffer())).toEqual(whole.slice(10, 20));
  expect((await json("/api/dataset-stats")).downloads).toBe(1);
});
test("tracker, and a score that survives", async () => {
  expect((await json("/api/track?q=iphone")).candidates).toHaveLength(8);
  const pow = await json("/api/pow-challenge");
  let n = 0;
  while (leadingZeroBits(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pow.challenge + n)))) < pow.difficulty) n++;
  const send = () =>
    fetch(`${base}/api/hunt/score`, { method: "POST", body: JSON.stringify({ handle: "ada", answers: { c1: "patchbay-core", c2: "patchbay", c4: "wrong" }, token: "0123456789abcdef", powChallenge: pow.challenge, powNonce: String(n) }) });
  expect((await send()).status).toBe(200);
  expect((await send()).status).toBe(400);
  expect((await json("/api/hunt/leaderboard")).top).toMatchObject([{ handle: "ada", solved: 2 }]);
});
test("one visitor can't hold every search slot", async () => {
  const q = `${base}/api/hunt?mode=regex&q=${encodeURIComponent(ENDLESS)}`;
  const codes = await Promise.all([1, 2, 3, 4].map(() => fetch(q).then((r) => r.status)));
  expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(2);
  expect((await json("/api/hunt?q=x&tail=1")).error).toBeUndefined();
}, 25_000);
test("archive files left in dist are not served", async () => {
  const dir = join(ROOT, "dist", "_data", "test");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "x.json"), "every-device");
  try {
    for (const p of ["/_data/test/x.json", "/%5fdata/test/x.json", "//_data/test/x.json", "/a/../_data/test/x.json", "/a/%2e%2e%2f_data/test/x.json"])
      expect(await (await fetch(base + p)).text()).not.toContain("every-device");
    expect((await fetch(`${base}/%zz`)).status).toBe(404);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
test("nothing outside the site is served", async () => {
  for (const p of ["/..%2f..%2fetc/passwd", "/%2e%2e/package.json", "/.env", "/data/site.sqlite", "/api/logs/..%2fsite.sqlite"]) {
    const text = await (await fetch(base + p)).text();
    expect(text).not.toContain("root:");
    expect(text).not.toContain('"scripts"');
    expect(text).not.toContain("SQLite");
  }
});
