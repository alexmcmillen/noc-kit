/**
 * The live site, on the NOC box next to the collector. Serves the built pages
 * from dist/ and /api from the files that the analyzer keeps up to date.
 *
 *   bun run build && NOC_SECRET=... bun run start
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join, normalize } from "node:path";
import { Hono, type Context } from "hono";
import { fileSource, listDays } from "../hunt/files";
import { hunt, type HuntResult } from "../hunt/engine";
import { DATA_DIR, LOG_DIR, ROOT, dataFile } from "../lib/paths";
import { SECURITY_HEADERS, api, type Backend, type Usage } from "./api";
import { ALL_SQL, KEEP_BEST_SQL, fromRow, type StoredRow } from "./scores";
import { shapeDevice, shapeMerged, trackIndex, type Movements, type ScheduleStats, type TrackIndex } from "./track";
import { visitor } from "./visitor";

const PORT = Number(process.env.PORT ?? 3000);
/** 127.0.0.1 behind a reverse proxy, the box's own address otherwise. */
const HOST = process.env.HOST ?? "127.0.0.1";
/** Set to 1 only behind a proxy that writes X-Forwarded-For itself. */
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
/** Without one, a restart only cancels the scores being sent at that moment. */
const SECRET = process.env.NOC_SECRET || crypto.randomUUID() + crypto.randomUUID();
if (SECRET.length < 32) {
  console.error("[site] NOC_SECRET has to be 32 or more random characters, or left empty.");
  process.exit(1);
}
const DIST = join(ROOT, "dist");

mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(dataFile("site.sqlite"));
db.exec(`
  PRAGMA journal_mode = WAL;
  ${await Bun.file(join(ROOT, "migrations", "0001_site.sql")).text()}
`);

/** A JSON file, parsed again only after it changes. */
function cached<T>(path: string): () => Promise<T | null> {
  let mtime = 0;
  let value: T | null = null;
  return async () => {
    const f = Bun.file(path);
    const stat = await f.stat().catch(() => null);
    if (!stat) return null;
    if (stat.mtimeMs !== mtime) {
      value = await f.json();
      mtime = stat.mtimeMs;
    }
    return value;
  };
}
const movements = cached<Movements>(dataFile("movements.json"));
const schedule = cached<ScheduleStats>(dataFile("schedule-stats.json"));
let index: { of: Movements; value: TrackIndex } | null = null;

const usageRow = () => db.query("SELECT * FROM usage WHERE id = 1").get() as Usage;
function count(kind: "download" | "hunt", bytes: number) {
  db.query(
    kind === "download"
      ? "UPDATE usage SET downloads = downloads + 1, download_bytes = download_bytes + ? WHERE id = 1"
      : "UPDATE usage SET hunt_queries = hunt_queries + 1, hunt_bytes = hunt_bytes + ? WHERE id = 1",
  ).run(bytes);
}

const ips = new WeakMap<Request, string>();
const windows = new Map<string, { n: number; until: number }>();
// Everyone at the venue shares one address, so these are limits per building.
const PER_MINUTE = { score: 30, track: 240 };
function visitorOf(c: Context): string {
  const forwarded = TRUST_PROXY ? c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() : "";
  return visitor(forwarded || ips.get(c.req.raw) || "?");
}
setInterval(() => {
  for (const [k, w] of windows) if (w.until < Date.now()) windows.delete(k);
}, 60_000).unref();

/** Sends a file, or the part of it that was asked for. */
function send(path: string, name: string, type: string, req: Request): Response | null {
  const f = Bun.file(path);
  if (!f.size) return null;
  const headers: Record<string, string> = {
    "Content-Type": type,
    "Content-Disposition": `attachment; filename="${name}"`,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (m) {
    const from = Number(m[1]);
    const to = Math.min(m[2] ? Number(m[2]) : Infinity, f.size - 1);
    if (from > to)
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${f.size}` } });
    return new Response(f.slice(from, to + 1), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${from}-${to}/${f.size}` },
    });
  }
  count("download", f.size);
  return new Response(f, { headers });
}

const HUNTS_AT_ONCE = 4;
/** Raise it when the whole venue comes in through one address. */
const HUNTS_EACH = Number(process.env.HUNTS_PER_VISITOR || 2);
const HUNT_KILL_MS = 6_000;
/** Who has searches running, one entry per search. */
const hunting: string[] = [];

/** New lines since the last look. Cheap enough to do here, unlike a search. */
const newest = fileSource(LOG_DIR);
const tailSource = {
  ...newest,
  // Yesterday's too, for a page that is open across midnight.
  days: async () => (await newest.days()).filter((d) => !d.gz).slice(-2),
};
const TAIL_LIMITS = { scanBudget: 4 * 1024 * 1024, timeBudgetMs: 200 };

const backend: Backend = {
  async json(name) {
    const f = Bun.file(name === "shame" ? join(ROOT, "event", "findings.json") : dataFile(`${name}.json`));
    return (await f.exists()) ? f.stream() : null;
  },
  tracker: {
    async index() {
      const m = await movements();
      if (!m) return null;
      if (index?.of !== m) index = { of: m, value: trackIndex(m) };
      return index.value;
    },
    async device(mac) {
      const m = await movements();
      const d = m && Object.hasOwn(m.devices, mac) ? m.devices[mac] : null;
      return d ? shapeDevice(d, m!, await schedule()) : null;
    },
    async merged(ip) {
      const m = await movements();
      return m && shapeMerged(ip, m, await schedule());
    },
  },
  scores: {
    all: async () => (db.query(ALL_SQL).all() as StoredRow[]).map(fromRow),
    async keepBest(r) {
      db.query(KEEP_BEST_SQL).run(r.handle, r.points, r.solved, JSON.stringify(r.ids), r.ts, r.owner);
    },
  },
  days: async () => listDays(LOG_DIR),
  log: async (name, req) =>
    send(join(LOG_DIR, name), name, name.endsWith(".gz") ? "application/gzip" : "text/plain; charset=utf-8", req),
  pcap: async (name, req) =>
    send(join(ROOT, "event", "pcaps", name), name, "application/vnd.tcpdump.pcap", req),
  async hunt(params, c) {
    // A regular expression can run forever, so those always get their own process.
    if (params.tail && params.mode !== "regex") return hunt(tailSource, params, TAIL_LIMITS);
    const who = visitorOf(c);
    if (hunting.length >= HUNTS_AT_ONCE || hunting.filter((h) => h === who).length >= HUNTS_EACH) return null;
    hunting.push(who);
    const gone = c.req.raw.signal;
    try {
      const proc = Bun.spawn(["nice", "-n", "10", "bun", join(ROOT, "hunt", "cli.ts"), JSON.stringify(params)], {
        stdout: "pipe",
        stderr: "ignore",
      });
      const kill = () => proc.kill(9);
      const killer = setTimeout(kill, HUNT_KILL_MS);
      gone.addEventListener("abort", kill, { once: true });
      const out = await new Response(proc.stdout).text();
      clearTimeout(killer);
      gone.removeEventListener("abort", kill);
      if ((await proc.exited) !== 0 || !out.trim())
        return { error: "that took too long; simplify the pattern" };
      const result = JSON.parse(out) as HuntResult;
      if (!("error" in result) && !params.tail) count("hunt", out.length);
      return result;
    } finally {
      hunting.splice(hunting.indexOf(who), 1);
    }
  },
  usage: async () => usageRow(),
  async allow(c, what) {
    const key = `${what}|${visitorOf(c)}`;
    const now = Date.now();
    const w = windows.get(key);
    if (!w || w.until < now) windows.set(key, { n: 1, until: now + 60_000 });
    else if (++w.n > PER_MINUTE[what]) return false;
    return true;
  },
  async spend(id, expiresAt) {
    db.query("DELETE FROM spent WHERE expires_at < ?").run(Date.now());
    return db.query("INSERT OR IGNORE INTO spent (id, expires_at) VALUES (?, ?)").run(id, expiresAt).changes > 0;
  },
  secret: () => SECRET,
  difficulty: Number(process.env.POW_BITS || 18),
};

const app = new Hono();
app.use("*", async (c, next) => {
  await next();
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v);
});
app.get("/api", (c) => page(c));
app.route("/api", api(() => backend, { maxAge: 0 }));
app.get("*", (c) => page(c));

async function page(c: Context): Promise<Response> {
  let path: string;
  try {
    path = normalize(decodeURIComponent(c.req.path));
  } catch {
    return c.text("not found", 404);
  }
  // Archive files, the tracker's lists among them, are for the Worker alone.
  if (/(^|[\\/])_data([\\/]|$)/.test(path)) return c.text("not found", 404);
  const f = Bun.file(join(DIST, path));
  if (path !== "/" && !path.includes("..") && (await f.exists()))
    return new Response(f, {
      headers: { "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache" },
    });
  if (path.startsWith("/assets/")) return c.text("not found", 404);
  const html = Bun.file(join(DIST, "index.html"));
  if (!(await html.exists())) return c.text("Run `bun run build` first.", 503);
  return new Response(html, { headers: { "Cache-Control": "no-cache" } });
}

export const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  idleTimeout: 255,
  // Nothing here takes uploads. The only thing sent in is a score.
  maxRequestBodySize: 65_536,
  fetch(req, srv) {
    ips.set(req, srv.requestIP(req)?.address ?? "?");
    return app.fetch(req);
  },
});
console.log(`[site] http://${HOST}:${server.port}, data in ${DATA_DIR}`);
