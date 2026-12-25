/**
 * The device tracker's answers. Used by the live site (from movements.json)
 * and by the archive (from files prepared at build time). It answers about one
 * device at a time, and there is no way to ask for a list.
 */
import { event } from "../event/config";
import { venueDate } from "../lib/time";

export type Segment = {
  sn: string;
  ap_name: string;
  room: string;
  floor: string;
  first_ts: number;
  last_ts: number;
  minutes: number;
  events: number;
  best_signal: number | null;
  bands: string[];
  floor_change: boolean;
};
type Trail = {
  mac: string;
  ip: string | null;
  name: string | null;
  randomized_mac: boolean;
  first_ts: number;
  last_ts: number;
  distinct_aps: number;
  segments: Segment[];
};
type MergedTrail = {
  ip: string;
  macs: string[];
  mac_count: number;
  first_ts: number;
  last_ts: number;
  distinct_aps: number;
  segments: Segment[];
};
export type Movements = {
  generated_at: string;
  aps: Array<{ sn: string; name: string; room: string; floor: string; x: number; y: number }>;
  devices: Record<string, Trail>;
  by_ip: Record<string, { mac: string; lease_ts: number }>;
  by_name: Record<string, string[]>;
  identities?: Record<string, MergedTrail>;
  identity_by_mac?: Record<string, string>;
};
export type ScheduleStats = {
  rooms: Record<string, string[]>;
  shared_rooms: string[];
  events: Array<{
    id: string;
    title: string;
    type: string;
    room: string;
    room_key: string;
    persons: string[];
    day: string;
    start_local: string;
    start_utc: string;
    minutes: number;
    url: string | null;
  }>;
};
export type TrackedDevice = ReturnType<typeof shapeDevice>;

/** What the tracker needs to look a device up, without the trails themselves. */
export type TrackIndex = {
  generated_at: string;
  by_ip: Record<string, [mac: string, leaseTs: number]>;
  by_name: Record<string, string[]>;
};
export interface TrackStore {
  index(): Promise<TrackIndex | null>;
  /** A device by address, "aa:bb:cc:dd:ee:ff". */
  device(mac: string): Promise<TrackedDevice | null>;
  /** The joined trail of an inside IP that several addresses used, if any did. */
  merged(ip: string): Promise<TrackedDevice | null>;
}

const MAX_CANDIDATES = 8;
/** Less overlap than this is somebody walking past the door. */
const TALK_MIN_MINUTES = 5;

function trailDays(segments: Segment[]): string[] {
  return [...new Set(segments.map((s) => venueDate(s.first_ts)))].sort();
}

function identityFor(idx: Movements, d: Trail) {
  const ip = idx.identity_by_mac?.[d.mac];
  const merged = ip ? idx.identities?.[ip] : undefined;
  const source = merged ?? d;
  const days = trailDays(source.segments);
  const rotated = Boolean(merged && merged.mac_count > 1);
  if (days.length < 2 && !rotated) return null;
  return {
    ip: merged?.ip ?? d.ip,
    days,
    day_count: days.length,
    mac_count: merged?.mac_count ?? 1,
    randomized: d.randomized_mac,
    /** The address changed, and the same inside IP joined the trail again. */
    rotated,
    other_macs: merged ? merged.macs.filter((m) => m !== d.mac) : [],
    distinct_aps: source.distinct_aps,
  };
}

/**
 * Sessions a device was in the room for. That is not the same as attending: a
 * phone in the hallway can use the room's radio. Joined on access point names,
 * which both files carry.
 */
function talksFor(d: Trail, sched: ScheduleStats) {
  const roomByAp = new Map<string, string>();
  for (const [key, names] of Object.entries(sched.rooms))
    for (const n of names) roomByAp.set(n, key);
  const shared = new Set(sched.shared_rooms ?? []);

  const rows = [];
  for (const ev of sched.events) {
    const start = Date.parse(ev.start_utc);
    if (!Number.isFinite(start) || !ev.minutes) continue;
    const end = start + ev.minutes * 60_000;
    let overlap = 0;
    for (const s of d.segments) {
      if (roomByAp.get(s.ap_name) !== ev.room_key) continue;
      overlap += Math.max(0, Math.min(end, s.last_ts) - Math.max(start, s.first_ts));
    }
    const present = Math.round(overlap / 60_000);
    if (present < TALK_MIN_MINUTES) continue;
    rows.push({
      id: ev.id,
      title: ev.title,
      type: ev.type,
      room: ev.room,
      room_key: ev.room_key,
      persons: ev.persons,
      day: ev.day,
      start_local: ev.start_local,
      start_utc: ev.start_utc,
      start_ms: start,
      length_minutes: ev.minutes,
      minutes_present: present,
      coverage_pct: Math.min(100, Math.round((present / ev.minutes) * 100)),
      shared_room: shared.has(ev.room_key),
      url: ev.url,
      concurrent: [] as string[],
    });
  }
  // Sessions behind the same radios at the same time are one row, because
  // nothing in the logs can say which of them it was.
  const seen = new Map<string, (typeof rows)[number]>();
  const out: typeof rows = [];
  for (const r of rows) {
    const key = `${r.room_key}|${r.start_ms}|${r.length_minutes}`;
    const first = seen.get(key);
    if (first) first.concurrent.push(r.title);
    else {
      seen.set(key, r);
      out.push(r);
    }
  }
  return out.sort((a, b) => a.start_ms - b.start_ms);
}

export function shapeDevice(d: Trail, idx: Movements, sched: ScheduleStats | null) {
  return {
    ...d,
    days: trailDays(d.segments),
    talks: sched ? talksFor(d, sched) : [],
    identity: identityFor(idx, d),
  };
}

export function shapeMerged(ip: string, idx: Movements, sched: ScheduleStats | null) {
  const m = idx.identities?.[ip];
  const mac = idx.by_ip[ip]?.mac;
  const d = mac ? idx.devices[mac] : undefined;
  if (!m || m.mac_count < 2 || !d) return null;
  const { first_ts, last_ts, distinct_aps, segments } = m;
  return shapeDevice({ ...d, first_ts, last_ts, distinct_aps, segments }, idx, sched);
}

export function trackIndex(idx: Movements): TrackIndex {
  return {
    generated_at: idx.generated_at,
    by_ip: Object.fromEntries(
      Object.entries(idx.by_ip).map(([ip, h]) => [ip, [h.mac, h.lease_ts]]),
    ),
    by_name: idx.by_name,
  };
}

/** Any accepted spelling of a hardware address, or null. */
export function normalizeMac(q: string): string | null {
  if (!/^[0-9a-f]{2}([:-]?)([0-9a-f]{2}\1){4}[0-9a-f]{2}$/i.test(q)) return null;
  return q.toLowerCase().replace(/[:-]/g, "").match(/.{2}/g)!.join(":");
}

function isInside(ip: string): boolean {
  return (
    /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && event.insideNetworks.some((n) => ip.startsWith(n))
  );
}

export type TrackAnswer = { status: 200 | 400; body: Record<string, unknown> };
const NO_MATCH: TrackAnswer = {
  status: 200,
  body: { resolved: false, reason: "no device matches that" },
};

export async function track(store: TrackStore, rawQuery: string): Promise<TrackAnswer> {
  const raw = rawQuery.trim();
  if (!raw || raw.length > 64)
    return { status: 400, body: { error: "give me an IP, a device name, or a MAC" } };
  const idx = await store.index();
  if (!idx) return { status: 200, body: { status: "pending" } };

  const found = (by: string, device: TrackedDevice | null, extra = {}): TrackAnswer =>
    device
      ? { status: 200, body: { resolved: true, by, device, ...extra, generated_at: idx.generated_at } }
      : NO_MATCH;

  const mac = normalizeMac(raw);
  if (mac) return found("mac", await store.device(mac));

  if (isInside(raw)) {
    const hit = Object.hasOwn(idx.by_ip, raw) ? idx.by_ip[raw] : null;
    if (!hit) return NO_MATCH;
    const device = (await store.merged(raw)) ?? (await store.device(hit[0]));
    return found("ip", device, { lease_ts: hit[1] });
  }

  // A name: the exact one, or else names that start with it, or else names
  // that hold it. Several matches come back as a short list to choose from.
  const q = raw.toLowerCase();
  if (q.length < 2) return NO_MATCH;
  const names = Object.keys(idx.by_name);
  const pool =
    [(n: string) => n === q, (n: string) => n.startsWith(q), (n: string) => n.includes(q)]
      .map((test) => names.filter(test))
      .find((hits) => hits.length) ?? [];
  const macs = [...new Set(pool.flatMap((n) => idx.by_name[n]))];
  if (macs.length === 0) return NO_MATCH;
  if (macs.length === 1) return found("name", await store.device(macs[0]));
  const shown = await Promise.all(macs.slice(0, MAX_CANDIDATES).map((m) => store.device(m)));
  return {
    status: 200,
    body: {
      resolved: false,
      truncated: macs.length > MAX_CANDIDATES,
      candidates: shown.flatMap((d) =>
        d
          ? [{ mac: d.mac, name: d.name, ip: d.ip, first_ts: d.first_ts, last_ts: d.last_ts, distinct_aps: d.distinct_aps }]
          : [],
      ),
    },
  };
}
