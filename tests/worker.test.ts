import { expect, test } from "bun:test";
import { event } from "../event/config";
import app, { type Env } from "../worker/index";

const INSIDE = `${event.insideNetworks[0]}0.7`.split(".").slice(0, 4).join(".");

const files: Record<string, [string, string]> = {
  "/": ["text/html", "<title>front page</title>"],
  "/_data/telemetry.json": ["application/json", '{"conference_final":true}'],
  "/_data/days.json": ["application/json", '[{"name":"fortios-2030-05-18.log.gz","stem":"fortios-2030-05-18","bytes":3,"gz":true}]'],
  "/_data/track/index.json": ["application/json", `{"generated_at":"x","by_ip":{"${INSIDE}":["02:00:00:00:00:01",5]},"by_name":{}}`],
  "/_data/track/device/020000000001.json": ["application/json", '{"mac":"02:00:00:00:00:01"}'],
  "/assets/a.js": ["text/javascript", "1"],
  "/video/a.mp4": ["video/mp4", "0123456789"],
};
const env = {
  ASSETS: {
    async fetch(req: Request | string) {
      const { pathname } = new URL(typeof req === "string" ? req : req.url);
      const [type, body] = files[pathname] ?? files["/"];
      return new Response(body, { headers: { "Content-Type": type, "Cache-Control": "max-age=9" } });
    },
  },
  LOGS: {
    async get(name: string, o?: { range: Headers }) {
      if (name !== "fortios-2030-05-18.log.gz") return null;
      return { body: o ? "b" : "abc", size: 3, httpEtag: '"e"', range: o ? { offset: 1, length: 1 } : undefined };
    },
  },
  NOC_SECRET: "x".repeat(32),
  NOINDEX: "1",
} as unknown as Env;
const get = (path: string, headers = {}) => app.request(`https://noc.test${path}`, { headers }, env);

test("pages and finished numbers, with the security headers", async () => {
  const page = await get("/hunt");
  expect(await page.text()).toContain("front page");
  expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
  expect(page.headers.get("x-robots-tag")).toContain("noindex");
  expect(await (await get("/api")).text()).toContain("front page");
  expect(await (await get("/api/telemetry")).json()).toEqual({ conference_final: true });
});
test("tracker files answer only through the tracker", async () => {
  for (const p of ["/_data/track/index.json", "/_data/track/device/020000000001.json", "/_data/", "//_data/track/index.json", "/%5fdata/track/index.json"]) {
    const text = await (await get(p)).text();
    expect(text).not.toContain("by_ip");
    expect(text).not.toContain("02:00");
  }
  expect(await (await get(`/api/track?q=${INSIDE}`)).json()).toMatchObject({ resolved: true, by: "ip", lease_ts: 5 });
  expect(await (await get("/api/track?q=02:00:00:00:00:09")).json()).toMatchObject({ resolved: false });
});
test("a missing script or block is a 404, not the front page", async () => {
  expect((await get("/assets/a.js")).status).toBe(200);
  expect((await get("/assets/gone.js")).status).toBe(404);
  expect((await get("/_blocks/gone.bin")).status).toBe(404);
});
test("logs download whole or in part", async () => {
  const whole = await get("/api/logs/fortios-2030-05-18.log.gz");
  expect([whole.status, await whole.text()]).toEqual([200, "abc"]);
  const some = await get("/api/logs/fortios-2030-05-18.log.gz", { Range: "bytes=1-1" });
  expect([some.status, some.headers.get("content-range")]).toEqual([206, "bytes 1-1/3"]);
  expect((await get("/api/logs/fortios-2030-05-19.log.gz")).status).toBe(404);
  expect((await get("/api/hunt?q=x")).status).toBe(410);
});
test("video in parts", async () => {
  expect(await (await get("/video/a.mp4")).text()).toBe("0123456789");
  for (const [range, want, header] of [
    ["bytes=0-1", "01", "bytes 0-1/10"],
    ["bytes=7-", "789", "bytes 7-9/10"],
    ["bytes=-2", "89", "bytes 8-9/10"],
    ["bytes=5-99", "56789", "bytes 5-9/10"],
  ]) {
    const r = await get("/video/a.mp4", { Range: range });
    expect([r.status, await r.text(), r.headers.get("content-range")]).toEqual([206, want, header]);
  }
  expect((await get("/video/a.mp4", { Range: "bytes=10-" })).status).toBe(416);
});
