import type { HuntParams, HuntResult } from "../../hunt/engine";
import type { FromWorker } from "./hunt-worker";
import { ARCHIVE } from "./mode";

/** With nothing arriving for this long, the pattern is what's stuck. */
const STUCK_MS = 20_000;

let worker: Worker | null = null;
let waiting: { id: number; done: (r: HuntResult) => void; timer: ReturnType<typeof setTimeout> } | null = null;
let nextId = 1;
let fetched = 0;

/** Bytes this page has downloaded for archive searches. */
export const downloadedBytes = () => fetched;

function finish(result: HuntResult) {
  if (!waiting) return;
  clearTimeout(waiting.timer);
  const { done } = waiting;
  waiting = null;
  done(result);
}
function giveUp(error: string) {
  worker?.terminate();
  worker = null;
  finish({ error });
}
const watch = () => setTimeout(() => giveUp("that took too long; simplify the pattern"), STUCK_MS);

function start(): Worker {
  const w = new Worker(new URL("./hunt-worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    if (m.kind === "fetched") {
      fetched += m.bytes;
      if (waiting) {
        clearTimeout(waiting.timer);
        waiting.timer = watch();
      }
    } else if (m.id === waiting?.id) {
      finish(m.kind === "result" ? m.result : { error: "search failed, try again" });
    }
  };
  w.onerror = () => giveUp("search failed, try again");
  return w;
}

function searchHere(params: HuntParams): Promise<HuntResult> {
  if (waiting) cancel();
  worker ??= start();
  return new Promise((done) => {
    waiting = { id: nextId++, done, timer: watch() };
    worker!.postMessage({ id: waiting.id, params });
  });
}

async function searchServer(p: HuntParams): Promise<HuntResult> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p))
    if (v !== undefined && v !== "" && v !== false) q.set(k, v === true ? "1" : String(v));
  const res = await fetch(`/api/hunt?${q}`, { headers: { Accept: "application/json" } });
  const json = await res.json();
  return res.ok ? json : { error: json.error ?? `search failed (${res.status})` };
}

/** Stops the search under way, a runaway pattern included. */
export function cancel() {
  if (waiting) giveUp("stopped");
}
export const search = ARCHIVE ? searchHere : searchServer;
