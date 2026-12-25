/**
 * Movement index for the /track page.
 *
 * Turns the raw FortiOS syslog into a per-device trail around the venue, using
 * the access point each client associated to as a position fix. Runs on the
 * receiver's slower cadence, never inside a request handler, so /api/track
 * reads a prebuilt index instead of scanning logs on an open path.
 *
 * Output: movements.json. It is never served whole: /api/track resolves one
 * query to one device, so there is no way to list devices.
 */

import { createReadStream, readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { join } from "node:path";
import { event } from "../event/config";
import type { AccessPoint } from "../lib/event-types";
import { isDefaultName, isRandomizedMac } from "../lib/fortios";
import { LOG_DIR, LOG_NAME, dataFile } from "../lib/paths";
import { venueDate } from "../lib/time";

const DHCP_NAMES = dataFile("dhcp-names.json");
const OUT_MOVEMENTS = dataFile("movements.json");
const AP_META: Record<string, AccessPoint> = event.accessPoints;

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
const RE_SIGNAL = /\bsignal=(-?\d+)\b/;
const RE_SRCIP = /\bsrcip=(\d+\.\d+\.\d+\.\d+)\b/;
const RE_APSN = /\bapsn="([^"]+)"/;
const RE_RADIOBAND = /\bradioband="([^"]+)"/;
const RE_DHCP_MAC = /\bmac="([0-9A-Fa-f:]+)"/;
const RE_DHCP_IP = /\bip=(\d+\.\d+\.\d+\.\d+)\b/;
const RE_DHCP_HOST = /\bhostname="([^"]*)"/;

function lineTs(line: string): number | null {
  const d = RE_DATE.exec(line)?.[1];
  const t = RE_TIME.exec(line)?.[1];
  if (!d || !t) return null;
  const ts = Date.parse(`${d}T${t}Z`);
  return Number.isFinite(ts) ? ts : null;
}

/** FortiOS radioband -> a short band label. Mirrors analyze.ts. */
function bandLabel(raw: string): string | null {
  const s = raw.toUpperCase();
  if (/\(6G\)|6GHZ/.test(s)) return "6 GHz";
  if (/\(5G\)|5GHZ/.test(s)) return "5 GHz";
  if (/\(2G\)|2\.4GHZ|^2G$/.test(s)) return "2.4 GHz";
  return null;
}

type Obs = { t: number; sn: string; signal: number | null };
type Segment = {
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

// Merge-below threshold for probe noise sandwiched between two stays at the
// same AP, and the minimum dwell we still surface as its own segment.
const PROBE_NOISE_MS = 30 * 1000;
const MAX_OBS_PER_MAC = 8000;
const MAX_SEGMENTS_PER_DEVICE = 400;

/**
 * Collapse noisy point observations into dwell segments keyed on AP serial.
 * A phone sitting still probes neighbouring APs and looks like it bounces, so
 * a sub-30-second visit wedged between two longer stays at the same AP is
 * discarded as probe noise rather than drawn as a walk down the hall.
 */
function collapse(obs: Obs[], bandsBySn: Map<string, Set<string>>): Segment[] {
  if (obs.length === 0) return [];
  obs.sort((a, b) => a.t - b.t);

  // First pass: merge consecutive same-serial runs.
  type Run = { sn: string; first: number; last: number; events: number; best: number | null };
  const runs: Run[] = [];
  for (const o of obs) {
    const cur = runs[runs.length - 1];
    if (cur && cur.sn === o.sn) {
      cur.last = o.t;
      cur.events++;
      if (o.signal !== null && (cur.best === null || o.signal > cur.best)) cur.best = o.signal;
    } else {
      runs.push({ sn: o.sn, first: o.t, last: o.t, events: 1, best: o.signal });
    }
  }

  // Second pass: drop short A-B-A probe blips, then remerge the two A runs.
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 1; i < runs.length - 1; i++) {
      const prev = runs[i - 1];
      const mid = runs[i];
      const next = runs[i + 1];
      const midSpan = mid.last - mid.first;
      if (prev.sn === next.sn && mid.sn !== prev.sn && midSpan < PROBE_NOISE_MS) {
        prev.last = next.last;
        prev.events += mid.events + next.events;
        if (next.best !== null && (prev.best === null || next.best > prev.best)) prev.best = next.best;
        runs.splice(i, 2);
        changed = true;
        break;
      }
    }
  }

  const segments: Segment[] = [];
  let prevFloor: string | null = null;
  for (const r of runs) {
    const meta = AP_META[r.sn];
    if (!meta) continue; // cannot place an unknown serial on the map
    const bands = [...(bandsBySn.get(r.sn) ?? [])].sort();
    const floorChange = prevFloor !== null && prevFloor !== meta.floor;
    segments.push({
      sn: r.sn,
      ap_name: meta.name,
      room: meta.room,
      floor: meta.floor,
      first_ts: r.first,
      last_ts: r.last,
      minutes: Math.max(1, Math.round((r.last - r.first) / 60000)),
      events: r.events,
      best_signal: r.best,
      bands,
      floor_change: floorChange,
    });
    prevFloor = meta.floor;
  }
  return segments.slice(0, MAX_SEGMENTS_PER_DEVICE);
}

type DhcpEntry = { name: string; ip: string; ts: number };

async function main() {
  const dhcp: Record<string, DhcpEntry> = await Bun.file(DHCP_NAMES).json().catch(() => ({}));

  // ip -> newest mac lease, for IP resolution and the traffic-band join.
  const macByIp = new Map<string, { mac: string; ts: number }>();
  for (const [mac, e] of Object.entries(dhcp)) {
    if (!e?.ip) continue;
    const prev = macByIp.get(e.ip);
    if (!prev || (e.ts ?? 0) > prev.ts) macByIp.set(e.ip, { mac, ts: e.ts ?? 0 });
  }

  const obsByMac = new Map<string, Obs[]>();
  // (mac, sn) -> band set, learned from traffic events via the device's IP.
  const bandsByMacSn = new Map<string, Map<string, Set<string>>>();
  // Full DHCP lease history: which MACs wore which IP, over the whole corpus.
  // This is what exposes MAC randomization: the address rotates but the pool
  // hands the same client the same IP for the length of a 7-day lease.
  const leasesByIp = new Map<string, Map<string, { first: number; last: number; host: string | null }>>();

  const files = readdirSync(LOG_DIR)
    .filter((f) => LOG_NAME.test(f))
    .sort();

  for (const f of files) {
    for await (const line of fileLines(join(LOG_DIR, f))) {
      if (line.includes('subtype="wireless"')) {
        const mac = RE_STAMAC.exec(line)?.[1];
        if (!mac || mac === "N/A") continue;
        const sn = RE_SN.exec(line)?.[1];
        if (!sn || sn === "N/A" || !AP_META[sn]) continue;
        const ts = lineTs(line);
        if (ts === null) continue;
        let arr = obsByMac.get(mac);
        if (!arr) { arr = []; obsByMac.set(mac, arr); }
        if (arr.length >= MAX_OBS_PER_MAC) continue;
        const sig = RE_SIGNAL.exec(line)?.[1];
        arr.push({ t: ts, sn, signal: sig !== undefined ? Number(sig) : null });
        continue;
      }
      if (line.includes('type="traffic"')) {
        const apsn = RE_APSN.exec(line)?.[1];
        if (!apsn || !AP_META[apsn]) continue;
        const raw = RE_RADIOBAND.exec(line)?.[1];
        const band = raw ? bandLabel(raw) : null;
        if (!band) continue;
        const ip = RE_SRCIP.exec(line)?.[1];
        if (!ip) continue;
        const owner = macByIp.get(ip);
        if (!owner) continue;
        let m = bandsByMacSn.get(owner.mac);
        if (!m) { m = new Map(); bandsByMacSn.set(owner.mac, m); }
        let set = m.get(apsn);
        if (!set) { set = new Set(); m.set(apsn, set); }
        set.add(band);
        continue;
      }
      if (line.includes('dhcp_msg="Ack"')) {
        const mac = RE_DHCP_MAC.exec(line)?.[1]?.toLowerCase();
        const ip = RE_DHCP_IP.exec(line)?.[1];
        const ts = lineTs(line);
        if (!mac || !ip || ts === null) continue;
        const host = RE_DHCP_HOST.exec(line)?.[1] ?? null;
        let m = leasesByIp.get(ip);
        if (!m) { m = new Map(); leasesByIp.set(ip, m); }
        const e = m.get(mac);
        if (!e) m.set(mac, { first: ts, last: ts, host: host && host !== "N/A" ? host : null });
        else {
          if (ts < e.first) e.first = ts;
          if (ts > e.last) e.last = ts;
          if (!e.host && host && host !== "N/A") e.host = host;
        }
        continue;
      }
    }
  }

  // Build the per-device index.
  type Device = {
    mac: string;
    ip: string | null;
    name: string | null;
    randomized_mac: boolean;
    first_ts: number;
    last_ts: number;
    distinct_aps: number;
    segments: Segment[];
  };
  const devices: Record<string, Device> = {};
  const byIp: Record<string, { mac: string; lease_ts: number }> = {};
  const byName: Record<string, string[]> = {};

  for (const [mac, obs] of obsByMac) {
    const segments = collapse(obs, bandsByMacSn.get(mac) ?? new Map());
    if (segments.length === 0) continue;
    const dh = dhcp[mac];
    const first = segments[0].first_ts;
    const last = segments[segments.length - 1].last_ts;
    const distinct = new Set(segments.map((s) => s.sn)).size;
    devices[mac] = {
      mac,
      ip: dh?.ip ?? null,
      name: dh?.name ?? null,
      randomized_mac: isRandomizedMac(mac),
      first_ts: first,
      last_ts: last,
      distinct_aps: distinct,
      segments,
    };
    if (dh?.name) {
      const key = dh.name.toLowerCase();
      (byName[key] ??= []).push(mac);
    }
  }
  // IP -> newest device that both has a lease and appears in the trail index.
  for (const [ip, owner] of macByIp) {
    if (devices[owner.mac]) byIp[ip] = { mac: owner.mac, lease_ts: owner.ts };
  }

  /**
   * IP identity layer. A 7-day DHCP lease outlives any single randomized MAC:
   * a phone that rotates its address between sessions is handed the same IP
   * each time, so the IP, not the MAC, is the stable handle. Group every
   * trail-bearing MAC that wore a given IP into one identity and merge their
   * dwell segments, which reconstructs a multi-day walk that MAC randomization
   * was meant to prevent.
   *
   * The one failure mode is genuine pool reuse: an IP freed by one guest and
   * later leased to another.  It is rare, and it
   * shows up as two different chosen hostnames on the same IP. When that
   * happens the merge is refused rather than fusing two strangers under one
   * identity, which would be exactly the false correlation this project keeps
   * declining to make.
   */
  type Identity = {
    ip: string;
    macs: string[];
    mac_count: number;
    randomized_count: number;
    names: string[];
    days: number;
    first_ts: number;
    last_ts: number;
    distinct_aps: number;
    segments: Segment[];
    reassigned: boolean;
  };
  const identities: Record<string, Identity> = {};
  const identityByMac: Record<string, string> = {};
  // Bucket by the venue's calendar date. An evening session can cross UTC
  // midnight, which would overcount the days a device was present.
  const dayKey = venueDate;

  for (const [ip, leaseMacs] of leasesByIp) {
    // Only MACs that actually produced a movement trail are worth merging.
    const macs = [...leaseMacs.keys()].filter((m) => devices[m]);
    if (macs.length < 2) continue;

    const specificNames = new Set<string>();
    for (const m of macs) {
      const h = leaseMacs.get(m)?.host ?? devices[m].name;
      if (h && !isDefaultName(h)) specificNames.add(h);
    }
    // Two distinct chosen names on one IP means the pool reassigned it. Refuse.
    if (specificNames.size > 1) continue;

    const segments = macs
      .flatMap((m) => devices[m].segments)
      .sort((a, b) => a.first_ts - b.first_ts);
    const days = new Set(segments.map((s) => dayKey(s.first_ts)));
    const names = [
      ...new Set(
        macs
          .map((m) => leaseMacs.get(m)?.host ?? devices[m].name)
          .filter((n): n is string => Boolean(n)),
      ),
    ];
    const identity: Identity = {
      ip,
      macs,
      mac_count: macs.length,
      randomized_count: macs.filter((m) => isRandomizedMac(m)).length,
      names,
      days: days.size,
      first_ts: segments[0].first_ts,
      last_ts: segments[segments.length - 1].last_ts,
      distinct_aps: new Set(segments.map((s) => s.sn)).size,
      segments: segments.slice(0, MAX_SEGMENTS_PER_DEVICE),
      reassigned: false,
    };
    identities[ip] = identity;
    for (const m of macs) identityByMac[m] = ip;
  }

  // Per-trail multi-day spans. This is the larger privacy finding: a
  // randomized MAC is not a rotating MAC. iOS and Android pick one random
  // address per network and keep it, so the same "anonymous" MAC (and the
  // same DHCP-leased IP) traces a device across every day it attends.
  let multiDayTrails = 0;
  let multiDayRandomized = 0;
  let maxTrailDays = 0;
  for (const d of Object.values(devices)) {
    const days = new Set(d.segments.map((s) => dayKey(s.first_ts)));
    if (days.size > maxTrailDays) maxTrailDays = days.size;
    if (days.size >= 2) {
      multiDayTrails++;
      if (d.randomized_mac) multiDayRandomized++;
    }
  }

  const idStats = {
    // Trail-based: how far a single stable identity (MAC or IP) reaches.
    multi_day_trails: multiDayTrails,
    multi_day_randomized: multiDayRandomized,
    max_trail_days: maxTrailDays,
    // Rotation-based: the rarer case where the MAC actually changed but the
    // DHCP pool re-leased the same IP, re-fusing the trail across addresses.
    rotated_identities: Object.keys(identities).length,
    rotated_multi_day: Object.values(identities).filter((i) => i.days >= 2).length,
    max_macs_one_ip: Object.values(identities).reduce(
      (mx, i) => Math.max(mx, i.mac_count),
      0,
    ),
  };

  const apList = Object.entries(AP_META).map(([sn, m]) => ({
    sn,
    name: m.name,
    room: m.room,
    floor: m.floor,
    x: m.x,
    y: m.y,
  }));

  const movements = {
    generated_at: new Date().toISOString(),
    note:
      "Per-device movement trail from FortiOS wireless events, keyed on client MAC, positioned by the AP each client associated to. Served one device at a time via /api/track. Most clients announce a randomized MAC, but randomized is not rotating: the address is chosen once per network and kept, and the DHCP lease holds the same IP for a week, so a single stable identity traces a device across every day it attends.",
    aps: apList,
    device_count: Object.keys(devices).length,
    devices,
    by_ip: byIp,
    by_name: byName,
    identities,
    identity_by_mac: identityByMac,
    identity_stats: idStats,
  };
  await Bun.write(OUT_MOVEMENTS, JSON.stringify(movements));

  console.log(
    `[movements] devices=${movements.device_count} aps=${apList.length} ` +
      `multiDay=${idStats.multi_day_trails} rotated=${idStats.rotated_identities}`,
  );
}

await main();
