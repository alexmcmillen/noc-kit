/**
 * Schedule attendance: joins the conference schedule (pretalx or frab JSON in
 * event/schedule.json) to what the access points actually saw, so every talk,
 * workshop and village gets a device count.
 *
 * Two things make this harder than it looks and both are handled explicitly
 * rather than papered over:
 *
 * 1. The schedule publishes venue time with its offset; the syslog is UTC.
 *    Every window is converted through the offset in the schedule itself,
 *    never through a hardcoded one.
 * 2. Rooms do not map one-to-one onto access points. A ballroom has several,
 *    and several villages can share one. Where schedule rooms sit behind the
 *    same radios we cannot tell their crowds apart, so those events are marked
 *    resolution:"shared" and the page says so instead of pretending.
 *
 * Presence model: a device counts toward an event if it produced any wireless
 * event on one of that room's access points during the window, or if its observations
 * bracket the window on the same room (associated before, still there after,
 * quiet in between). Idle devices otherwise vanish mid-talk.
 */

import { createReadStream, readdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { join } from "node:path";
import { event } from "../event/config";
import { LOG_DIR, LOG_NAME, ROOT, dataFile } from "../lib/paths";

const SCHEDULE = join(ROOT, "event", "schedule.json");
const OUT = dataFile("schedule-stats.json");
/** The conference is over, whatever the clock says. */
const FINAL = process.argv.includes("--final");

/** Schedule room name -> room key, first match wins. */
function scheduleRoomKey(room: string): string | null {
  return event.talkRooms.find((r) => room.startsWith(r.match))?.key ?? null;
}

/**
 * Access point serial -> room key. Keyed on serial because access points get
 * renamed while the conference runs, and lines from before the first naming
 * carry the bare serial.
 */
const AP_ROOM: Record<string, { room: string; name: string }> = Object.fromEntries(
  Object.entries(event.accessPoints)
    .filter(([, ap]) => ap.talkRoom)
    .map(([sn, ap]) => [sn, { room: ap.talkRoom!, name: ap.name }]),
);

/** Rooms whose access points are shared by more than one schedule room. */
const SHARED_ROOMS = new Set(event.sharedTalkRooms);

type Ev = {
  id: string;
  title: string;
  type: string;
  room: string;
  roomKey: string;
  persons: string[];
  track: string | null;
  startMs: number;
  endMs: number;
  startLocal: string;
  day: string;
  url: string | null;
};

function loadSchedule(): Ev[] {
  const raw = JSON.parse(readFileSync(SCHEDULE, "utf8"));
  const conf = raw.schedule.conference;
  const out: Ev[] = [];
  for (const day of conf.days) {
    for (const [room, evs] of Object.entries<any>(day.rooms)) {
      const roomKey = scheduleRoomKey(room);
      if (!roomKey) continue;
      for (const e of evs) {
        // e.date carries the offset (for example -04:00), so Date parses it correctly
        // into UTC with no manual arithmetic.
        const startMs = Date.parse(e.date);
        if (!Number.isFinite(startMs)) continue;
        const [hh, mm] = String(e.duration ?? "00:00").split(":").map(Number);
        const durMs = ((hh || 0) * 60 + (mm || 0)) * 60_000;
        if (durMs <= 0) continue;
        out.push({
          id: String(e.guid ?? e.id),
          title: e.title,
          type: e.type,
          room,
          roomKey,
          persons: (e.persons ?? []).map((p: any) => p.public_name ?? p.name).filter(Boolean),
          track: e.track ?? null,
          startMs,
          endMs: startMs + durMs,
          startLocal: `${e.start}`,
          day: day.date,
          url: e.url ?? null,
        });
      }
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** Streams a log file, gz-aware, yielding lines. */
async function* fileLines(path: string): AsyncGenerator<string> {
  const stream = path.endsWith(".gz")
    ? createReadStream(path).pipe(createGunzip())
    : createReadStream(path);
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

const RE_DATE = /\bdate=(\d{4}-\d{2}-\d{2})\b/;
const RE_TIME = /\btime=(\d{2}:\d{2}:\d{2})\b/;
const RE_SN = /\bsn="([^"]+)"/;
const RE_STAMAC = /\bstamac="([^"]+)"/;

async function main() {
  const events = loadSchedule();
  if (events.length === 0) {
    console.log("[schedule] no sessions in event/schedule.json, nothing to count");
    return;
  }

  // mac -> observations [tsMs, roomKey], appended in file order (chronological).
  const obs = new Map<string, { t: number; r: string }[]>();

  const files = readdirSync(LOG_DIR)
    .filter((f) => LOG_NAME.test(f))
    .sort();

  for (const f of files) {
    for await (const line of fileLines(join(LOG_DIR, f))) {
      if (!line.includes('subtype="wireless"')) continue;
      const mac = RE_STAMAC.exec(line)?.[1];
      if (!mac || mac === "N/A") continue;
      const sn = RE_SN.exec(line)?.[1];
      if (!sn || sn === "N/A") continue;
      const room = AP_ROOM[sn]?.room;
      if (!room) continue;

      const d = RE_DATE.exec(line)?.[1];
      const t = RE_TIME.exec(line)?.[1];
      if (!d || !t) continue;
      const ts = Date.parse(`${d}T${t}Z`);
      if (!Number.isFinite(ts)) continue;

      let arr = obs.get(mac);
      if (!arr) { arr = []; obs.set(mac, arr); }
      // Every observation is kept. An earlier version collapsed same-room runs
      // down to first+last to save memory, which silently deleted the middle of
      // any stay longer than PRESENCE_CAP: a device sitting through a 50-minute
      // talk went invisible for the back half of it, undercounting exactly the
      // people who stayed. The corpus only holds a few hundred thousand of
      // these, so keeping them all is both cheap and correct.
      arr.push({ t: ts, r: room });
    }
  }

  /**
   * Turn point-in-time observations into presence intervals. A device seen at
   * a room at t is treated as still there until its next observation anywhere,
   * capped at PRESENCE_CAP so a laptop that was in the main hall at 11am and
   * next appears at 4pm does not get counted as sitting there for five hours.
   */
  const PRESENCE_CAP = 30 * 60_000;
  type Iv = { mac: string; r: string; a: number; b: number };
  const intervals: Iv[] = [];
  for (const [mac, arr] of obs) {
    for (let i = 0; i < arr.length; i++) {
      const cur = arr[i];
      const next = arr[i + 1];
      const end = next ? Math.min(next.t, cur.t + PRESENCE_CAP) : cur.t + PRESENCE_CAP;
      intervals.push({ mac, r: cur.r, a: cur.t, b: Math.max(end, cur.t + 60_000) });
    }
  }
  intervals.sort((x, y) => x.a - y.a);

  /**
   * Two numbers per event, because they answer different questions:
   *   devices = unique devices that passed through during the window. Rewards
   *             all-day villages by construction.
   *   peak    = most devices in the room at once (5-minute bins). This is the
   *             one worth ranking on, since it compares a 50-minute talk to an
   *             8-hour village fairly.
   */
  const BIN = 5 * 60_000;
  const stats = new Map<string, { uniq: Set<string>; peak: number }>();
  for (const e of events) stats.set(e.id, { uniq: new Set(), peak: 0 });

  const byRoom = new Map<string, Iv[]>();
  for (const iv of intervals) {
    let a = byRoom.get(iv.r);
    if (!a) { a = []; byRoom.set(iv.r, a); }
    a.push(iv);
  }

  for (const e of events) {
    const pool = byRoom.get(e.roomKey);
    if (!pool) continue;
    const st = stats.get(e.id)!;
    const relevant = pool.filter((iv) => iv.b > e.startMs && iv.a < e.endMs);
    for (const iv of relevant) st.uniq.add(iv.mac);
    for (let t = e.startMs; t < e.endMs; t += BIN) {
      const binEnd = t + BIN;
      const here = new Set<string>();
      for (const iv of relevant) {
        if (iv.b > t && iv.a < binEnd) here.add(iv.mac);
      }
      if (here.size > st.peak) st.peak = here.size;
    }
  }

  const rows = events.map((e) => ({
    id: e.id,
    title: e.title,
    type: e.type,
    room: e.room,
    room_key: e.roomKey,
    persons: e.persons,
    track: e.track,
    day: e.day,
    start_local: e.startLocal,
    start_utc: new Date(e.startMs).toISOString(),
    minutes: Math.round((e.endMs - e.startMs) / 60000),
    devices: stats.get(e.id)!.uniq.size,
    peak: stats.get(e.id)!.peak,
    resolution: SHARED_ROOMS.has(e.roomKey) ? "shared" : "exact",
    // Events sharing a cohort sat in the same measured space at the same time,
    // so their numbers are one measurement, not a contest. The UI groups them
    // rather than ranking Workshop A above Workshop B on identical data.
    cohort: `${e.roomKey}|${e.startMs}|${e.endMs}`,
    url: e.url,
    ended: FINAL || Date.now() > e.endMs,
  }));

  const out = {
    generated_at: new Date().toISOString(),
    source: event.scheduleUrl ?? null,
    note:
      "Device counts are unique wireless clients seen on that room's access points during the scheduled window. Schedule times are venue time; logs are UTC; conversion uses the offset published in the schedule feed.",
    rooms: Object.values(AP_ROOM).reduce<Record<string, string[]>>((acc, { room, name }) => {
      (acc[room] ??= []).push(name);
      return acc;
    }, {}),
    shared_rooms: [...SHARED_ROOMS],
    events: rows,
  };
  await Bun.write(OUT, JSON.stringify(out));
  console.log(
    `[schedule] sessions=${rows.length} ended=${rows.filter((r) => r.ended).length} devices=${obs.size}`,
  );
}

await main();
