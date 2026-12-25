/** One copy of /api/telemetry, shared by every panel on the page. */
import { useSyncExternalStore } from "react";

const POLL_MS = 60_000;
type State = { data: any; error: boolean };
let state: State = { data: null, error: false };
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function set(next: State) {
  state = next;
  for (const l of listeners) l();
}
async function load() {
  try {
    const res = await fetch("/api/telemetry", { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json();
    set({ data, error: false });
    // Final numbers never change again.
    if (data?.conference_final) stop();
  } catch {
    set({ ...state, error: true });
  }
}
function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}
function subscribe(l: () => void) {
  listeners.add(l);
  if (listeners.size === 1 && !state.data?.conference_final) {
    void load();
    timer = setInterval(load, POLL_MS);
  }
  return () => {
    listeners.delete(l);
    if (listeners.size === 0) stop();
  };
}

export function useTelemetry<T = any>(): { data: T | null; error: boolean } {
  return useSyncExternalStore(subscribe, () => state) as { data: T | null; error: boolean };
}
