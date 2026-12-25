/** The made-up conference, from its generated logs to every number shown. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { ALL, normalizeAnswer } from "../lib/challenges";
import { ROOT } from "../lib/paths";
import { shapeDevice, shapeMerged, track, trackIndex, type Movements, type ScheduleStats, type TrackStore } from "../server/track";

const data = mkdtempSync(join(tmpdir(), "noc-"));
const env = { ...process.env, NOC_DATA: data, NOC_LOGS: join(data, "logs"), NOC_OFFLINE: "1" };
afterAll(() => rmSync(data, { recursive: true }));

async function run(...args: string[]) {
  const p = Bun.spawn(["bun", ...args], { cwd: ROOT, env, stdout: "pipe", stderr: "pipe" });
  const err = await new Response(p.stderr).text();
  if ((await p.exited) !== 0) throw new Error(err);
}
const json = async (name: string) => Bun.file(join(data, name)).json();
let log = "";
let t: any;
let idx: Movements;
type Counted = ScheduleStats["events"][number] & { devices: number; peak: number; ended: boolean; resolution: string };
let sched: Omit<ScheduleStats, "events"> & { events: Counted[] };
let store: TrackStore;

beforeAll(async () => {
  await run("sample/generate.ts");
  await run("analyzer/analyze.ts", "--final");
  await run("analyzer/schedule-stats.ts", "--final");
  await run("analyzer/movements.ts");
  log = readdirSync(env.NOC_LOGS).sort().map((f) => gunzipSync(readFileSync(join(env.NOC_LOGS, f))).toString()).join("");
  [t, idx, sched] = [await json("telemetry.json"), await json("movements.json"), await json("schedule-stats.json")];
  store = {
    index: async () => trackIndex(idx),
    device: async (m) => (idx.devices[m] ? shapeDevice(idx.devices[m], idx, sched) : null),
    merged: async (ip) => shapeMerged(ip, idx, sched),
  };
}, 60_000);

test("the final numbers agree with the raw lines", () => {
  const lines = log.trimEnd().split("\n");
  expect(t.conference_final).toBe(true);
  expect(t.totals.events_alltime).toBe(lines.length);
  const forward = lines.filter((l) => l.includes('subtype="forward"'));
  const field = (l: string, k: string) => Number(new RegExp(`\\b${k}=(\\d+)`).exec(l)?.[1] ?? 0);
  const sum = (k: string) => forward.reduce((s, l) => s + field(l, k), 0);
  expect(t.traffic.rcvd_bytes).toBe(sum("rcvdbyte"));
  expect(t.traffic.sent_bytes).toBe(sum("sentbyte"));
  expect(t.daybook_total_bytes).toBe(sum("rcvdbyte") + sum("sentbyte"));
  expect(t.dns.queries_24h).toBe(lines.filter((l) => l.includes('subtype="dns"')).length);
  const clients = new Set(forward.map((l) => /\bsrcmac="([^"]+)"/.exec(l)![1]));
  expect(t.totals.clients_total).toBe(clients.size);
  expect(t.daybook).toHaveLength(2);
  expect(t.social).toEqual({ since: null, dating: [], adult: [] });
  expect(t.daybook_peak_attendance).toBeGreaterThan(10);
});

test("every session was counted, and the main hall drew a crowd", () => {
  expect(sched.events).toHaveLength(13);
  for (const e of sched.events) {
    expect(e.ended).toBe(true);
    expect(e.peak).toBeGreaterThan(0);
    expect(e.devices).toBeGreaterThanOrEqual(e.peak);
  }
  const shared = sched.events.filter((e) => e.resolution === "shared");
  expect(shared.map((e) => e.room).sort()).toEqual(["Hack Lounge", "Lockpick Table"]);
  expect(new Set(shared.map((e) => e.peak)).size).toBe(1);
});

describe("the tracker", () => {
  test("finds one device by address, however it is written, and by inside IP", async () => {
    const d = Object.values(idx.devices).find((d) => d.ip && d.segments.length > 3)!;
    for (const q of [d.mac, d.mac.toUpperCase(), d.mac.replaceAll(":", "-"), d.mac.replaceAll(":", "")]) {
      const r = await track(store, q);
      expect(r.body).toMatchObject({ resolved: true, by: "mac", device: { mac: d.mac } });
    }
    const [ip, hit] = Object.entries(idx.by_ip)[0];
    expect((await track(store, ip)).body).toMatchObject({ by: "ip", device: { mac: hit.mac }, lease_ts: hit.lease_ts });
  });
  test("a name several devices share gives a short list, never everyone", async () => {
    const r = await track(store, "iphone");
    expect(r.body).toMatchObject({ resolved: false, truncated: true });
    expect(r.body.candidates as unknown[]).toHaveLength(8);
  });
  test("lists sessions the device was in the room for", async () => {
    const rows = await Promise.all(Object.keys(idx.devices).map((m) => store.device(m)));
    const withTalks = rows.filter((d) => d!.talks.length);
    expect(withTalks.length).toBeGreaterThan(rows.length / 2);
    for (const d of withTalks) for (const x of d!.talks) {
      expect(x.minutes_present).toBeGreaterThanOrEqual(5);
      expect(x.minutes_present).toBeLessThanOrEqual(x.length_minutes);
    }
  });
  test("anything else is no match, and outside addresses never resolve", async () => {
    for (const q of ["198.51.100.23", "zz", "a", "__proto__", "constructor", "10.20.0.999", "ff:ff:ff:ff:ff:ff", "*"])
      expect((await track(store, q)).body).toMatchObject({ resolved: false });
    expect((await track(store, "")).status).toBe(400);
    expect((await track(store, "x".repeat(65))).status).toBe(400);
  });
});

test("the sample hunt can be solved from the sample logs", () => {
  const f = (re: RegExp) => re.exec(log)?.[1] ?? "";
  const joined = new Map<string, Set<string>>();
  for (const m of log.matchAll(/ap="([^"]+)" vap="[^"]+" ssid="[^"]+" stamac="([^"]+)".*action="client-authentication"/g))
    joined.set(m[1], (joined.get(m[1]) ?? new Set()).add(m[2]));
  const busiest = [...joined].sort((a, b) => b[1].size - a[1].size)[0][0];
  const flood = /subtype="anomaly".*/.exec(log)![0];
  const txt = /.*qtype="TXT".*/.exec(log)![0];
  const answers = [
    f(/devname="([^"]+)"/),
    f(/ ssid="(patchbay)"/),
    f(/manuf="([^"]+)"/),
    f(/dhcp_msg="Ack".* lease=(\d+)/),
    /dstport=(\d+)/.exec(flood)![1],
    /qname="([^"]+)"/.exec(txt)![1],
    busiest,
    String(Number(/count=(\d+)/.exec(flood)![1]) + Number(/xid=(\d+)/.exec(txt)![1])),
  ];
  for (const [i, c] of ALL.entries())
    expect(c.hashes).toContain(new Bun.CryptoHasher("sha256").update(normalizeAnswer(answers[i])).digest("hex"));
});
