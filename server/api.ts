/**
 * Every /api route. The live server on the NOC box and the archive on
 * Cloudflare Workers both serve this; each passes in its own Backend.
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { event } from "../event/config";
import type { HuntParams, HuntResult, LogDay } from "../hunt/engine";
import { LOG_FILE } from "../lib/log-name";
import { issue, redeem } from "./pow";
import { claim, leaderboard, type ScoreStore } from "./scores";
import { track, type TrackStore } from "./track";

export type Usage = {
  since: string;
  downloads: number;
  download_bytes: number;
  hunt_queries: number;
  hunt_bytes: number;
};

export interface Backend {
  /** A finished JSON file, or null when it hasn't been made yet. */
  json(name: "telemetry" | "shame" | "schedule-stats"): Promise<BodyInit | null>;
  tracker: TrackStore;
  scores: ScoreStore;
  days(): Promise<LogDay[]>;
  /** The whole response, so each side can answer range requests its own way. */
  log(name: string, req: Request): Promise<Response | null>;
  pcap(name: string, req: Request): Promise<Response | null>;
  /** Left out in the archive, where searches run in the visitor's browser. */
  hunt?(params: HuntParams, c: Context): Promise<HuntResult | null>;
  usage(): Promise<Usage | null>;
  /** False when this visitor should slow down. */
  allow(c: Context, what: "score" | "track"): Promise<boolean>;
  /** See pow.ts. */
  spend(id: string, expiresAt: number): Promise<boolean>;
  secret(): string;
  difficulty: number;
}

export type ApiOptions = {
  /** How long a browser may keep finished data. 0 while the conference runs. */
  maxAge: number;
};

const BOARD_MS = 30_000;

export function api(backendOf: (c: Context) => Backend, { maxAge }: ApiOptions): Hono<any> {
  const app = new Hono();
  const cache = maxAge ? `public, max-age=${maxAge}` : "no-store";
  const slow = (c: Context) => c.json({ error: "Too many requests. Try again in a minute." }, 429);

  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  });
  app.onError((err, c) => {
    console.error(`[api] ${c.req.path}:`, err);
    return c.json({ error: "Internal server error" }, 500);
  });

  const file = (name: "telemetry" | "shame" | "schedule-stats", empty: object) =>
    async (c: Context) => {
      const body = await backendOf(c).json(name);
      if (body === null) return c.json(empty);
      return c.body(body as any, 200, { "Content-Type": "application/json", "Cache-Control": cache });
    };
  app.get("/telemetry", file("telemetry", { status: "pending", message: "No telemetry yet. Waiting for the first logs." }));
  app.get("/shame", file("shame", { entries: [] }));
  app.get("/schedule-stats", file("schedule-stats", { events: [] }));

  if (event.privacy.tracker) {
    app.get("/track/aps", (c) =>
      c.json({
        aps: Object.entries(event.accessPoints).map(([sn, { name, room, floor, x, y }]) => ({ sn, name, room, floor, x, y })),
      }),
    );
    app.get("/track", async (c) => {
      const b = backendOf(c);
      if (!(await b.allow(c, "track"))) return slow(c);
      const { status, body } = await track(b.tracker, c.req.query("q") ?? "");
      return c.json(body, status);
    });
  }

  app.get("/pow-challenge", async (c) => {
    const b = backendOf(c);
    return c.json(await issue(b.secret(), b.difficulty));
  });
  // Finished conferences get few scores and many readers, so the board is kept a moment.
  let board: { at: number; body: ReturnType<typeof leaderboard> } | null = null;
  app.get("/hunt/leaderboard", async (c) => {
    if (!maxAge || !board || Date.now() - board.at > BOARD_MS)
      board = { at: Date.now(), body: leaderboard(await backendOf(c).scores.all()) };
    return c.json(board.body);
  });
  const small = bodyLimit({ maxSize: 65_536, onError: (c) => c.json({ error: "Too large." }, 413) });
  app.post("/hunt/score", small, async (c) => {
    const b = backendOf(c);
    if (!(await b.allow(c, "score"))) return slow(c);
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") return c.json({ error: "Send JSON." }, 400);
    const refused = await redeem(b.secret(), body.powChallenge, body.powNonce, (id, exp) => b.spend(id, exp));
    if (refused) return c.json({ error: refused }, 400);
    const result = await claim(b.scores, body.handle, body.answers, body.token);
    board = null;
    return c.json(result, "error" in result ? 400 : 200);
  });

  const listing = async (c: Context) => {
    const days = event.privacy.publishLogs ? await backendOf(c).days() : [];
    return c.json({ files: days.map(({ name, stem, bytes, gz }) => ({ name, stem, bytes, gz })) });
  };
  app.get("/logs", listing);
  app.get("/hunt/files", listing);
  app.get("/logs/:name", async (c) => {
    const name = c.req.param("name");
    const res =
      event.privacy.publishLogs && LOG_FILE.test(name) ? await backendOf(c).log(name, c.req.raw) : null;
    return res ?? c.json({ error: "no such log" }, 404);
  });

  app.get("/pcaps", (c) => c.json({ files: event.pcaps }));
  app.get("/pcaps/:name", async (c) => {
    const name = c.req.param("name");
    const res = event.pcaps.some((p) => p.name === name) ? await backendOf(c).pcap(name, c.req.raw) : null;
    return res ?? c.json({ error: "no such capture" }, 404);
  });

  app.get("/dataset-stats", async (c) => c.json(await backendOf(c).usage()));

  app.get("/hunt", async (c) => {
    const b = backendOf(c);
    if (!b.hunt || !event.privacy.publishLogs)
      return c.json(
        { error: "Search runs in the browser here, at /hunt. To search from a script, download the daily files from /api/logs." },
        410,
      );
    const q = c.req.query();
    const result = await b.hunt({
      q: q.q ?? "",
      mode: q.mode ?? "plain",
      not: q.not ?? "",
      file: q.file ?? "all",
      order: q.order ?? "newest",
      cursor: q.cursor || undefined,
      limit: Number(q.limit) || undefined,
      tail: q.tail === "1",
    }, c);
    if (!result) return c.json({ error: "too many hunts in flight, try again in a moment" }, 429);
    return c.json(result, "error" in result ? 400 : 200);
  });

  app.get("/docs", (c) => c.redirect("/api", 302));
  app.notFound((c) => c.json({ error: "no such route" }, 404));
  return app;
}

/** One origin, no third parties, no framing. Styles are inline in a few places. */
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "geolocation=(), camera=(), microphone=(), payment=(), usb=()",
  "Strict-Transport-Security": "max-age=31536000",
};
