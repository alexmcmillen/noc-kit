import { beforeEach, expect, test } from "bun:test";
import { ALL, WAVES } from "../lib/challenges";
import { api, type Backend } from "../server/api";
import { leadingZeroBits } from "../server/pow";
import type { ScoreRow } from "../server/scores";

let rows: ScoreRow[];
let spent: Set<string>;
let b: Backend;
beforeEach(() => {
  rows = [];
  spent = new Set();
  b = {
    json: async (n) => (n === "telemetry" ? '{"ok":true}' : null),
    tracker: { index: async () => ({ generated_at: "", by_ip: {}, by_name: {} }), device: async () => null, merged: async () => null },
    scores: { all: async () => rows, keepBest: async (r) => void rows.push(r) },
    days: async () => [{ name: "fortios-2030-05-18.log.gz", stem: "fortios-2030-05-18", bytes: 5, gz: true }],
    log: async (name) => new Response(name),
    pcap: async () => null,
    usage: async () => null,
    allow: async () => true,
    spend: async (id) => !spent.has(id) && Boolean(spent.add(id)),
    secret: () => "secret secret secret secret secret",
    difficulty: 4,
  };
});
const get = (path: string, init?: RequestInit) => api(() => b, { maxAge: 0 }).request(path, init);

test("finished files, and a friendly answer before there are any", async () => {
  expect(await (await get("/telemetry")).json()).toEqual({ ok: true });
  expect(await (await get("/schedule-stats")).json()).toEqual({ events: [] });
});

test("only day files can be downloaded", async () => {
  expect(await (await get("/logs/fortios-2030-05-18.log.gz")).text()).toBe("fortios-2030-05-18.log.gz");
  for (const bad of ["..%2F.env", "site.sqlite", "fortios-2030-05-18.log.gz.part", "movements.json"])
    expect((await get(`/logs/${bad}`)).status).toBe(404);
  expect((await get("/pcaps/secret.pcap")).status).toBe(404);
});

test("the archive says where API search went, the live site searches", async () => {
  expect((await get("/hunt?q=x")).status).toBe(410);
  b.hunt = async (p) => ({ error: `${p.q}|${p.order}|${p.limit}` });
  const r = await get("/hunt?q=x&limit=5");
  expect(r.status).toBe(400);
  expect(await r.json()).toEqual({ error: "x|newest|5" });
  b.hunt = async () => null;
  expect((await get("/hunt?q=x")).status).toBe(429);
});

test("a score needs a fresh proof of work, and shows up on the board", async () => {
  const pow = await (await get("/pow-challenge")).json();
  let n = 0;
  while (leadingZeroBits(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pow.challenge + n)))) < pow.difficulty) n++;
  const id = WAVES[0].challenges[0].id;
  const post = () =>
    get("/hunt/score", {
      method: "POST",
      body: JSON.stringify({ handle: "ada", solved: [id], powChallenge: pow.challenge, powNonce: String(n) }),
    });
  expect(await (await post()).json()).toMatchObject({ success: true, solved: 1 });
  expect((await post()).status).toBe(400);
  const board = await (await get("/hunt/leaderboard")).json();
  expect(board).toMatchObject({ players: 1, board_challenges: ALL.length, challenge_solves: { [id]: 1 } });
  expect((await get("/hunt/score", { method: "POST", body: "not json" })).status).toBe(400);
});

test("too many requests, unknown routes and broken storage all answer in JSON", async () => {
  b.allow = async () => false;
  expect((await get("/track?q=x")).status).toBe(429);
  expect((await get("/nope")).status).toBe(404);
  b.scores.all = async () => {
    throw new Error("down");
  };
  const r = await get("/hunt/leaderboard");
  expect(r.status).toBe(500);
  expect(await r.json()).toEqual({ error: "Internal server error" });
});
