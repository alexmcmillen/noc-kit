/**
 * The archive, on Cloudflare Workers. Everything it answers was made by
 * `bun run archive`, except the leaderboard, which lives in D1, and the daily
 * log files, which it hands out from a private R2 bucket.
 */
import type { D1Database, R2Bucket, R2ObjectBody, RateLimit } from "@cloudflare/workers-types";
import { Hono, type Context } from "hono";
import type { LogDay } from "../hunt/engine";
import { SECURITY_HEADERS, api, type Backend, type Usage } from "../server/api";
import { ALL_SQL, KEEP_BEST_SQL, TRIM_SQL, fromRow, type StoredRow } from "../server/scores";
import type { TrackIndex, TrackedDevice } from "../server/track";

export type Env = {
  ASSETS: { fetch(req: Request | string): Promise<Response> };
  DB: D1Database;
  LOGS: R2Bucket;
  /** `npx wrangler secret put NOC_SECRET`, 32 or more random characters. */
  NOC_SECRET: string;
  SCORE_LIMIT?: RateLimit;
  TRACK_LIMIT?: RateLimit;
  /** "1" keeps search engines out, for a copy at a test address. */
  NOINDEX?: string;
};

/** Reads a file made at build time. The page itself comes back for a missing one. */
async function made(env: Env, path: string): Promise<Response | null> {
  const res = await env.ASSETS.fetch(`https://assets.local/_data/${path}`);
  return res.ok && res.headers.get("content-type")?.includes("json") ? res : null;
}
const parsed = async <T>(env: Env, path: string) => ((await made(env, path))?.json() ?? null) as Promise<T | null>;
let index: Promise<TrackIndex | null> | null = null;

async function download(obj: R2ObjectBody | null, name: string, type: string): Promise<Response | null> {
  if (!obj) return null;
  const headers = new Headers({
    "Content-Type": type,
    "Content-Disposition": `attachment; filename="${name}"`,
    "Accept-Ranges": "bytes",
    ETag: obj.httpEtag,
    "Cache-Control": "public, max-age=86400",
  });
  const r = obj.range as { offset?: number; length?: number } | undefined;
  const offset = r?.offset ?? 0;
  const length = r?.length ?? obj.size - offset;
  if (length === obj.size) return new Response(obj.body as unknown as ReadableStream, { headers });
  headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
  return new Response(obj.body as unknown as ReadableStream, { status: 206, headers });
}

function backend(c: Context<{ Bindings: Env }>): Backend {
  const env = c.env;
  return {
    json: async (name) => (await made(env, `${name}.json`))?.body ?? null,
    tracker: {
      index: () => (index ??= parsed<TrackIndex>(env, "track/index.json")),
      device: (mac) => parsed<TrackedDevice>(env, `track/device/${mac.replaceAll(":", "")}.json`),
      merged: (ip) => parsed<TrackedDevice>(env, `track/ip/${ip}.json`),
    },
    scores: {
      all: async () => (await env.DB.prepare(ALL_SQL).all<StoredRow>()).results.map(fromRow),
      async keepBest(r) {
        await env.DB.batch([
          env.DB.prepare(KEEP_BEST_SQL).bind(r.handle, r.points, r.solved, JSON.stringify(r.ids), r.ts),
          env.DB.prepare(TRIM_SQL),
        ]);
      },
    },
    days: async () => (await parsed<LogDay[]>(env, "days.json")) ?? [],
    async log(name, req) {
      const ranged = /^bytes=\d+-\d*$/.test(req.headers.get("range") ?? "");
      try {
        const obj = await env.LOGS.get(name, ranged ? { range: req.headers as never } : undefined);
        return await download(obj, name, name.endsWith(".gz") ? "application/gzip" : "text/plain; charset=utf-8");
      } catch (err) {
        // R2 throws when the range starts after the end of the file.
        if (ranged) return new Response(null, { status: 416 });
        throw err;
      }
    },
    async pcap(name) {
      const res = await env.ASSETS.fetch(`https://assets.local/_data/pcaps/${name}`);
      if (!res.ok || res.headers.get("content-type")?.includes("html")) return null;
      return new Response(res.body, {
        headers: {
          "Content-Type": "application/vnd.tcpdump.pcap",
          "Content-Disposition": `attachment; filename="${name}"`,
          "Cache-Control": "public, max-age=86400",
        },
      });
    },
    usage: () => parsed<Usage>(env, "usage.json"),
    async allow(c, what) {
      const limit = what === "score" ? env.SCORE_LIMIT : env.TRACK_LIMIT;
      return !limit || (await limit.limit({ key: c.req.header("cf-connecting-ip") ?? "?" })).success;
    },
    async spend(id, expiresAt) {
      const [, put] = await env.DB.batch([
        env.DB.prepare("DELETE FROM spent WHERE expires_at < ?").bind(Date.now()),
        env.DB.prepare("INSERT OR IGNORE INTO spent (id, expires_at) VALUES (?, ?)").bind(id, expiresAt),
      ]);
      return put.meta.changes > 0;
    },
    secret() {
      if (!env.NOC_SECRET || env.NOC_SECRET.length < 32) throw new Error("NOC_SECRET is not set");
      return env.NOC_SECRET;
    },
    difficulty: 18,
  };
}

const app = new Hono<{ Bindings: Env }>();
app.use("*", async (c, next) => {
  await next();
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v);
  if (c.env.NOINDEX === "1") c.header("X-Robots-Tag", "noindex, nofollow");
});
// The files behind the tracker answer through /api/track only, one at a time.
app.all("/_data/*", (c) => c.json({ error: "no such route" }, 404));
app.get("/api", async (c) => {
  const r = await c.env.ASSETS.fetch("https://assets.local/");
  return new Response(r.body, r);
});
app.route("/api", api((c) => backend(c), { maxAge: 300 }));
app.all("*", async (c) => {
  const pathname = decoded(new URL(c.req.url).pathname);
  // The route above matches one spelling of the address. This catches the rest.
  if (/(^|\/)_data(\/|$)/.test(pathname)) return c.json({ error: "no such route" }, 404);
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const type = res.headers.get("content-type") ?? "";
  // A missing file comes back as the front page. For a script or a block that
  // would be cached as the real thing for a year.
  if (/^\/(assets|_blocks)\//.test(pathname) && type.startsWith("text/html")) return c.text("not found", 404);
  if (/^(video|audio)\//.test(type) && c.req.method === "GET") return part(res, c.req.header("range"));
  return new Response(res.body, res);
});

function decoded(path: string): string {
  try {
    return decodeURIComponent(path).replace(/\\/g, "/");
  } catch {
    return path;
  }
}

/** Static files come whole. Safari only plays a video that can be sent in parts. */
async function part(res: Response, range = ""): Promise<Response> {
  const headers = new Headers(res.headers);
  headers.set("Accept-Ranges", "bytes");
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!m || res.status !== 200 || (!m[1] && !m[2])) return new Response(res.body, { status: res.status, headers });
  const all = await res.arrayBuffer();
  const size = all.byteLength;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  headers.delete("ETag");
  if (from > to) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  headers.set("Content-Range", `bytes ${from}-${to}/${size}`);
  headers.set("Content-Length", String(to - from + 1));
  return new Response(all.slice(from, to + 1), { status: 206, headers });
}

export default app;
