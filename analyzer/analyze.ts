/**
 * FortiOS log analyzer for the dashboard.
 *
 * Live: reads today's and yesterday's log, and writes telemetry.json, which the
 * site serves at /api/telemetry. The collector runs it every two minutes, and
 * it is safe to run by hand.
 *
 * Archive: `--final` reads every day of the conference at once, treats the
 * whole event as one window, and marks the result `conference_final`, which
 * switches the site from "right now" to totals.
 *
 * Files are streamed line by line, so memory stays flat at conference scale.
 * Interim traffic "update" logs (sentdelta/rcvddelta present) are handled
 * delta-aware so long-lived sessions are not double-counted; see sessionCum.
 *
 * Windows:
 *  - 24h rollup (Firewall Telemetry section)
 *  - prior hour + the hour before it (Network Status / Network Statistics,
 *    trends are prior hour vs the hour before)
 *
 * Network names come from Team Cymru's DNS interface with an on-disk cache
 * (asn-cache.json). NOC_OFFLINE=1 skips the lookups.
 */

import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promises as dns } from "node:dns";
import { event } from "../event/config";
import { isDefaultName, parseKv } from "../lib/fortios";
import { fileLines } from "../lib/lines";
import { DATA_DIR, LOG_DIR, LOG_NAME, dataFile } from "../lib/paths";
import { venueMidnight } from "../lib/time";

const FINAL = process.argv.includes("--final");
const OFFLINE = process.env.NOC_OFFLINE === "1";
mkdirSync(DATA_DIR, { recursive: true });

const OUT_PATH = dataFile("telemetry.json");
const ASN_CACHE_PATH = dataFile("asn-cache.json");
const HISTORY_PATH = dataFile("history.json");
const DHCP_NAMES_PATH = dataFile("dhcp-names.json");
const STA_AP_PATH = dataFile("sta-ap.json");
const HIST_BIN_MS = 15 * 60 * 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const ASN_LOOKUP_CAP = 150;
const ASN_CONCURRENCY = 10;

function top(map: Map<string, number>, n: number): Array<[string, number]> {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

function bump(map: Map<string, number>, key: string, by = 1) {
  if (!key) return;
  map.set(key, (map.get(key) ?? 0) + by);
}

type Trend = "up" | "down" | "flat";
function trend(cur: number, prev: number): Trend {
  if (prev === 0) return cur > 0 ? "up" : "flat";
  const r = cur / prev;
  return r > 1.2 ? "up" : r < 0.8 ? "down" : "flat";
}

const PRIVATE_IP_RE =
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|22[4-9]\.|2[3-5]\d\.)/;

const EXPORT_CONTROL_COUNTRIES = new Set([
  "China",
  "Russian Federation",
  "Iran",
  "North Korea",
  "Cuba",
  "Syria",
  "Belarus",
  "Venezuela",
  "Afghanistan",
  "Myanmar",
  "Saudi Arabia",
  "United Arab Emirates",
  "Pakistan",
]);

/** FortiGuard app-signature name fragments -> display name. */
const VPN_APPS: Array<[RegExp, string]> = [
  [/mullvad/i, "Mullvad VPN"],
  [/private.?relay/i, "Apple Private Relay"],
  [/private.?internet.?access|\bPIA\b/i, "Private Internet Access"],
  [/proton.?vpn/i, "ProtonVPN"],
  [/nord.?vpn/i, "NordVPN"],
  [/surfshark/i, "SurfShark"],
  [/\bivpn\b/i, "IVPN"],
  [/wireguard/i, "WireGuard"],
  [/openvpn/i, "OpenVPN"],
  [/dns.?over.?https|\bdoh\b|dns.?over.?tls/i, "DoH/DoT"],
  [/tailscale/i, "Tailscale"],
  [/zerotier/i, "ZeroTier"],
  [/\btor\b/i, "Tor"],
  [/express.?vpn/i, "ExpressVPN"],
  [/warp|cloudflare.?vpn/i, "Cloudflare WARP"],
];

const SOCIAL_APPS: Array<[RegExp, string]> = [
  [/tinder/i, "Tinder"],
  [/grindr/i, "Grindr"],
  [/scruff/i, "Scruff"],
  [/bumble/i, "Bumble"],
  [/hinge/i, "Hinge"],
  [/okcupid/i, "OkCupid"],
  [/fetlife/i, "FetLife"],
  [/onlyfans/i, "OnlyFans"],
  [/pornhub/i, "PornHub"],
  [/xhamster/i, "xHamster"],
  [/xvideos/i, "XVideos"],
  [/sniffies/i, "Sniffies"],
];

/**
 * Hunt hints. Display labels on the dashboard are often derived (brand names,
 * category rollups) and appear nowhere in the raw log text, so a naive deep
 * link would open an empty hunt. For those, remember the most common raw
 * string behind each label and publish it as the query. Keys are namespaced,
 * e.g. "bypass|WireGuard" -> `app="WireGuard"`.
 */
const hintCounts = new Map<string, Map<string, number>>();
function noteHint(label: string, raw: string) {
  if (!raw) return;
  let m = hintCounts.get(label);
  if (!m) {
    m = new Map();
    hintCounts.set(label, m);
  }
  m.set(raw, (m.get(raw) ?? 0) + 1);
}
function topHint(label: string): string | null {
  const m = hintCounts.get(label);
  if (!m) return null;
  let best: string | null = null;
  let bestN = 0;
  for (const [raw, n] of m)
    if (n > bestN) {
      best = raw;
      bestN = n;
    }
  return best;
}
/** Registrable-ish domain, so one hunt catches every subdomain of a service. */
function hostQuery(host: string): string {
  const parts = host.replace(/\.$/, "").toLowerCase().split(".");
  return parts.length > 2 ? parts.slice(-2).join(".") : parts.join(".");
}

function matchApp(list: Array<[RegExp, string]>, app: string): string | null {
  for (const [re, name] of list) if (re.test(app)) return name;
  return null;
}

function protoName(p: string): string {
  return p === "6" ? "TCP" : p === "17" ? "UDP" : p === "1" ? "ICMP" : "Other";
}

/**
 * FortiOS emits radioband in two dialects depending on the log family:
 *   client / AP status:  "802.11be (6G)", "802.11ax,n,g-only (2G)", "2G"
 *   rogue-AP scans:      "11AXGHE20", "11ACVHT80", "11BEAEHT160", "11NGHT20"
 * In the compact dialect the letter directly before the HT/VHT/HE/EHT token is
 * the band (G = 2.4 GHz, A = 5 GHz); VHT only ever existed on 5 GHz.
 */
function bandLabel(raw: string): string {
  const s = raw.toUpperCase();
  if (/\(6G\)|6GHZ/.test(s)) return "6 GHz";
  if (/\(5G\)|5GHZ/.test(s)) return "5 GHz";
  if (/\(2G\)|2\.4GHZ|^2G$/.test(s)) return "2.4 GHz";

  const m = s.match(/^11(?:BE|AX|AC|N|G|B|A)*?([GA])(?:EHT|VHT|HE|HT)/);
  if (m) return m[1] === "G" ? "2.4 GHz" : "5 GHz";
  if (/VHT/.test(s)) return "5 GHz";
  // "802.11n,g-only" and bare "11G": g-only rates exist on 2.4 GHz only
  if (/G-ONLY|^11G$|^11B$/.test(s)) return "2.4 GHz";
  return "other";
}

/** Best-of ranking so a roaming client is counted once, at its best radio. */
const BAND_RANK = ["other", "2.4 GHz", "5 GHz", "6 GHz"];
const PHY_RANK = [
  "legacy (a/b/g)",
  "Wi-Fi 4 (n)",
  "Wi-Fi 5 (ac)",
  "Wi-Fi 6/6E (ax)",
  "Wi-Fi 7 (be)",
];

function keepBest(
  map: Map<string, string>,
  key: string,
  value: string,
  rank: string[],
) {
  const cur = map.get(key);
  if (cur === undefined || rank.indexOf(value) > rank.indexOf(cur))
    map.set(key, value);
}

/**
 * PHY generation: the number people actually brag about. 802.11be is Wi-Fi 7,
 * ax is Wi-Fi 6/6E, ac is Wi-Fi 5, n is Wi-Fi 4. Multi-token strings like
 * "802.11be,ax,n,g-only" name the best rate the radio will accept, so the
 * highest generation present wins.
 */
function phyLabel(raw: string): string {
  const s = raw.toUpperCase();
  if (/BE|EHT/.test(s)) return "Wi-Fi 7 (be)";
  if (/AX|(?<!V)HE\d|GHE|AHE/.test(s)) return "Wi-Fi 6/6E (ax)";
  if (/AC|VHT/.test(s)) return "Wi-Fi 5 (ac)";
  if (/11N|,N,|N,G|HT/.test(s)) return "Wi-Fi 4 (n)";
  return "legacy (a/b/g)";
}

type WinAgg = {
  sentBytes: number;
  rcvdBytes: number;
  sessions: number;
  denies: number;
  clients: Set<string>;
  wifiClients: Set<string>;
  protoCounts: Map<string, number>;
  countryBytes: Map<string, number>;
  appBytes: Map<string, number>;
  vpnBytes: Map<string, number>;
  socialBytes: Map<string, number>;
  dstIpBytes: Map<string, number>;
  tlsCounts: Map<string, number>;
  webfilterBlocks: number;
  virusEvents: number;
  rogueAps: number;
};

function newWin(): WinAgg {
  return {
    sentBytes: 0,
    rcvdBytes: 0,
    sessions: 0,
    denies: 0,
    clients: new Set(),
    wifiClients: new Set(),
    protoCounts: new Map(),
    countryBytes: new Map(),
    appBytes: new Map(),
    vpnBytes: new Map(),
    socialBytes: new Map(),
    dstIpBytes: new Map(),
    tlsCounts: new Map(),
    webfilterBlocks: 0,
    virusEvents: 0,
    rogueAps: 0,
  };
}

/** Days on disk, oldest first. A day being compressed is read once. */
const onDisk = new Map<string, string>();
try {
  for (const n of readdirSync(LOG_DIR).filter((n) => LOG_NAME.test(n)).sort()) {
    const day = LOG_NAME.exec(n)![1];
    if (!onDisk.has(day)) onDisk.set(day, join(LOG_DIR, n));
  }
} catch {}

/** The archive's clock stops at the end of the last day it has logs for. */
const now = FINAL
  ? Date.parse(`${[...onDisk.keys()].at(-1) ?? "1970-01-01"}T23:59:59Z`)
  : Date.now();
const cutoff = FINAL ? 0 : now - WINDOW_MS;
const hourCutoff = FINAL ? 0 : now - 60 * 60 * 1000;
const prevHourCutoff = FINAL ? 0 : now - 2 * 60 * 60 * 1000;

const wanted = FINAL
  ? [...onDisk.keys()]
  : [1, 0].map((d) => new Date(now - d * 86_400_000).toISOString().slice(0, 10));
const files = wanted.flatMap((d) => onDisk.get(d) ?? []);

/**
 * The calendar days this run is authoritative for, taken from the filenames
 * it actually read. Log rotation is not perfectly aligned to midnight: a file
 * can open with a couple of lines from 23:58 the day before. Without this guard
 * the per-day persisted stores (alltime, social, ai) would see a partial bucket
 * for that day and overwrite the real one with those two events. Only days we scanned end to end may
 * replace a persisted entry; spillover from an adjacent day is dropped, which
 * costs a handful of events and saves an entire day of history.
 */
const scannedDays = new Set(
  files.map((f) => f.match(/fortios-(\d{4}-\d{2}-\d{2})\.log/)?.[1] ?? ""),
);

// 24h rollup state
let total = 0;
let lastHour = 0;
let denies = 0;
let accepts = 0;
let sentBytes = 0;
let rcvdBytes = 0;
let firstTs: number | null = null;
let lastTs: number | null = null;
const byType = new Map<string, number>();
const byLevel = new Map<string, number>();
const topSrc = new Map<string, number>();
const topDstPort = new Map<string, number>();
const topApps = new Map<string, number>();
const devices = new Set<string>();
const wifiEvents = new Map<string, number>();
// Per-day public-dst bytes for the all-time ASN leaderboard. Keyed by log
// date so finished days can be persisted before their file rotates out of
// the scan window.
const dayDstIpBytes = new Map<string, Map<string, number>>();
let authFailures = 0;
let adminEvents = 0;

// windowed state
const BIN_MS = 60 * 1000;
const BIN_COUNT = 60;
const binBytes = new Array(BIN_COUNT).fill(0);
const binSent = new Array(BIN_COUNT).fill(0);
const binRcvd = new Array(BIN_COUNT).fill(0);
const cur = newWin();
const prev = newWin();
type Talker = { name: string; ip: string; bytes: number };
const hourTalkers = new Map<string, Talker>();
let hourClientIpDetected = 0;

/**
 * FortiGate "System performance statistics" logs (logid 0100040704, every ~5
 * min) are the authoritative device-health source: CPU, memory, concurrent
 * session count, uptime, and cumulative wan1 byte counters. Unlike traffic
 * logs these need no delta reconstruction, so they are the honest answer to
 * both "how much crossed the uplink" and "how long has the box been up".
 */
type PerfSample = {
  ts: number;
  cpu: number;
  mem: number;
  sessions: number;
  uptime: number;
  txBytes: number;
  rxBytes: number;
};
const perfSamples: PerfSample[] = [];

/** waninfo format: name=wan1,bytes=<tx>/<rx>,packets=<tx>/<rx>; */
const WAN_BYTES = new RegExp(`name=${event.wanInterface},bytes=(\\d+)/(\\d+)`);
function parseWanBytes(waninfo: string): { tx: number; rx: number } | null {
  const m = waninfo.match(WAN_BYTES);
  return m ? { tx: Number(m[1]), rx: Number(m[2]) } : null;
}

/**
 * Wireless airspace: our own client radio mix vs the rogue APs we see.
 *
 * Radio mix is keyed by station MAC rather than by event, so one chatty laptop
 * cannot outvote a room full of phones. A device that roams between bands in
 * the window is counted at the best band and PHY it was seen using.
 */
const clientBandByMac = new Map<string, string>();
const clientPhyByMac = new Map<string, string>();
const assocMacs = new Set<string>();
const probeMacs = new Set<string>();
const rogueBands = new Map<string, number>();
const rogueSsids = new Map<string, number>();
const rogueManufs = new Map<string, number>();
const rogueBssids = new Set<string>();
const apChannels = new Map<string, number>();
const ssidClients = new Map<string, Set<string>>();

/** DNS visibility: query categories and most-resolved names (prior hour). */
const dnsCats = new Map<string, number>();
const dnsNames = new Map<string, number>();
let dnsQueries = 0;
let dnsHourQueries = 0;

/**
 * Hacker social preferences, dating and adult sites seen
 * in DNS + webfilter category logs. Keyed by service brand with unique-device
 * counts (by client IP) so one swipe-happy phone cannot run up the score.
 * Category ratings come from FortiGuard; no payloads are inspected.
 */
const DATING_CATS = new Set(["Dating"]);
const ADULT_CATS = new Set([
  "Pornography",
  "Other Adult Materials",
  "Nudity and Risque",
  "Alternative Sexuality",
  "Lingerie and Swimsuit",
  "Sex Education",
]);
const SOCIAL_BRANDS: Array<[RegExp, string]> = [
  [/scruff/i, "Scruff"],
  [/gotinder|tinder/i, "Tinder"],
  [/grindr/i, "Grindr"],
  [/bumble/i, "Bumble"],
  [/hinge\.co/i, "Hinge"],
  [/okcupid/i, "OkCupid"],
  [/match\.com/i, "Match"],
  [/feeld/i, "Feeld"],
  [/fetlife/i, "FetLife"],
  [/sniffies/i, "Sniffies"],
  [/growlr/i, "Growlr"],
  [/pornhub|phncdn/i, "PornHub"],
  [/xhamster/i, "xHamster"],
  [/xvideos/i, "XVideos"],
  [/xnxx/i, "XNXX"],
  [/onlyfans/i, "OnlyFans"],
  [/eporner/i, "EPorner"],
  [/redtube/i, "RedTube"],
  [/youporn/i, "YouPorn"],
  [/chaturbate/i, "Chaturbate"],
  [/stripchat/i, "Stripchat"],
  [/rule34/i, "Rule34"],
  [/e621/i, "e621"],
  [/literotica/i, "Literotica"],
];
type SocialAgg = {
  hits: number;
  devices: Set<string>;
  /** raw hostnames seen for this brand, so the panel can link into the logs */
  hosts: Map<string, number>;
};
type SocialDay = { dating: Map<string, SocialAgg>; adult: Map<string, SocialAgg> };
/**
 * Social tallies are all-time, not 24h: kept per calendar day and persisted,
 * so a day's counts survive its raw log being gzipped or pruned. Days present
 * in this run's scan overwrite their persisted entry; older days pass through.
 */
const SOCIAL_HISTORY_PATH = dataFile("social-history.json");
const socialByDay = new Map<string, SocialDay>();

/**
 * All-time (whole conference) unique-device store, persisted per calendar day
 * like social-history so a day's sets survive its raw log being gzipped or
 * pruned. Days scanned in this run replace their persisted entry; frozen
 * days pass through untouched. Seed missed/gzipped days with seed-alltime.ts.
 */
const ALLTIME_PATH = dataFile("alltime.json");
type AlltimeDay = {
  joined: string[];
  seen: string[];
  rogue: string[];
  clients: string[];
  wifi: string[];
  events: number;
  ap: Record<string, string[]>;
};
type AlltimeAgg = {
  joined: Set<string>;
  seen: Set<string>;
  rogue: Set<string>;
  clients: Set<string>;
  wifi: Set<string>;
  events: number;
  ap: Map<string, Set<string>>;
};
const alltimeByDay = new Map<string, AlltimeAgg>();

function dayAgg(day: string): AlltimeAgg {
  let d = alltimeByDay.get(day);
  if (!d) {
    d = {
      joined: new Set(),
      seen: new Set(),
      rogue: new Set(),
      clients: new Set(),
      wifi: new Set(),
      events: 0,
      ap: new Map(),
    };
    alltimeByDay.set(day, d);
  }
  return d;
}

/**
 * A station MAC counts as joined only on actions that imply a completed
 * association, or activity only possible after one (WPA handshake, DHCP,
 * DNS relay, band steering, load balancing). Pre-association chatter
 * (probes, auth/SAE attempts, assoc requests) and failure/deauth events do
 * not count: deauth frames at a hacker con include spoofed and hostile
 * MACs, and counting every non-probe event inflated "associated" by ~30%.
 */
const JOINED_ACTION =
  /^(assoc-resp|reassoc-resp|client-authentication$|client-ip-detected|client-balanced|client-idle|client-leave-wtp|client-disconnected-by-wtp|WPA-[1-4]\/4-key-msg|DHCP6?-|DNS-|WNM-action-)/;


function socialBrand(host: string): string {
  for (const [re, name] of SOCIAL_BRANDS) if (re.test(host)) return name;
  const parts = host.split(".");
  return parts.length > 2 ? parts.slice(-2).join(".") : host;
}

function bumpSocial(map: Map<string, SocialAgg>, host: string, dev: string) {
  const brand = socialBrand(host);
  const agg = map.get(brand) ?? {
    hits: 0,
    devices: new Set<string>(),
    hosts: new Map<string, number>(),
  };
  agg.hits++;
  if (dev) agg.devices.add(dev);
  const q = hostQuery(host);
  agg.hosts.set(q, (agg.hosts.get(q) ?? 0) + 1);
  map.set(brand, agg);
}

function collectSocial(catdesc: string, host: string, dev: string, day: string) {
  const isDating = DATING_CATS.has(catdesc);
  if (!isDating && !ADULT_CATS.has(catdesc)) return;
  let d = socialByDay.get(day);
  if (!d) {
    d = { dating: new Map(), adult: new Map() };
    socialByDay.set(day, d);
  }
  bumpSocial(isDating ? d.dating : d.adult, host, dev);
}

/**
 * Internet background radiation: connections from the internet to the
 * gateway itself (traffic subtype "local", srcintf wan1). Excluded from all
 * attendee stats and surfaced as its own who-is-knocking panel.
 */
const pokeSrcIps = new Map<string, number>();
const pokeCountries = new Map<string, number>();
const pokeServices = new Map<string, number>();
let pokeAttempts = 0;
let pokeDenied = 0;
let pokeHourAttempts = 0;

/** 24h security posture: anomaly (DoS) events and UTM outcomes. Most UTM
 * profiles run in monitor mode, so "monitored" is the honest headline. */
const anomalyAttacks = new Map<string, number>();
const anomalySrcs = new Map<string, number>();
let anomalyTotal = 0;
let anomalyLast: number | null = null;
let wfBlocked24 = 0;
let wfMonitored24 = 0;
let ipsEvents24 = 0;
let virusEvents24 = 0;
const riskLevels = new Map<string, number>();

/** Per-AP fleet: unique 24h clients and last-seen time, keyed by AP serial. */
const AP_CAPACITY = event.accessPointsDeployed ?? Object.keys(event.accessPoints).length;
const AP_ACTIVE_MS = 15 * 60 * 1000;
/** An AP counts as online if ANY event names its serial within the hour.
 *  Idle APs still heartbeat via background rogue scans (sndetected/snclosest),
 *  so client chatter is not required to prove an AP alive. */
const AP_ONLINE_MS = 60 * 60 * 1000;
/** Venue-local (ET) calendar day: "today" stats reset at midnight venue time,
 *  because on day 2+ a trailing 24h window still contains most of yesterday
 *  and reads as a near-copy of the since-power-on total. */
const venueDayStart = venueMidnight(now);
const isVenueToday = (t: number) => t >= venueDayStart;
const assocToday = new Set<string>();
const apFleet = new Map<
  string,
  { clients: Set<string>; today: Set<string>; recent: Set<string>; lastSeen: number }
>();
/**
 * AP serial -> assigned name, learned from the ap= field on wireless events.
 * Some event types put the VAP/SSID name in ap=, so those values are skipped.
 */
const apNames = new Map<string, string>();

/**
 * MAC -> hostname learned from DHCP Ack logs, persisted across runs because a
 * lease can outlive the 24h analysis window. Traffic logs carry srcmac but
 * rarely srcname, so this is what puts real device names on top talkers.
 */
type DhcpName = { name: string; ip: string; ts: number };
let dhcpNames: Record<string, DhcpName> = {};
try {
  dhcpNames = JSON.parse(readFileSync(DHCP_NAMES_PATH, "utf8"));
} catch {}

/**
 * MAC -> last AP the station joined, persisted because a device can stay
 * associated long after its join event ages out of the readable log window.
 * This is what lets "clients now" count devices that are quietly passing
 * traffic instead of only devices that re-associated in the last 15 minutes.
 */
const staAp = new Map<string, { sn: string; ts: number }>();
try {
  const stored: Record<string, { sn: string; ts: number }> = JSON.parse(
    readFileSync(STA_AP_PATH, "utf8"),
  );
  for (const [mac, v] of Object.entries(stored)) staAp.set(mac, v);
} catch {}

// full-history throughput bins (sent/rcvd bytes per 15 min, whole 24h window)
const histBins = new Map<number, { s: number; r: number }>();
/** Unique traffic clients per 15-min bin (attendance curve) and right now. */
const histClients = new Map<number, Set<string>>();
const nowClients = new Set<string>();
const NOW_MS = 15 * 60 * 1000;

/**
 * Beacon watch: per (src, dst, port) session-arrival statistics, kept O(1)
 * per pair via streaming mean/variance of inter-session gaps. Highly regular,
 * long-running, low-volume conversations to public IPs score as beacon-like.
 * Regular is not the same as malicious (NTP, push keepalives, smart junk),
 * so the panel presents candidates, not verdicts.
 */
type BeaconAgg = {
  n: number;
  first: number;
  prev: number;
  sumGap: number;
  sumGap2: number;
  bytes: number;
  srcmac: string | null;
  country: string;
  service: string;
};
const beaconPairs = new Map<string, BeaconAgg>();

/** Privacy & protocols (24h): MAC randomization share, QUIC vs TCP on 443,
 *  and the running IPv6 session count (a proud, public zero so far). */
const randMacs = new Set<string>();
const globalMacs = new Set<string>();
let quic443 = 0;
let tcp443 = 0;
let ipv6Sessions = 0;

/**
 * VPN companies (24h): brand from control-plane DNS/webfilter hostnames
 * (unique devices, so one reconnect-happy laptop cannot sweep it), plus
 * tunnel endpoints from wire-protocol ports, grouped by ASN owner.
 * proton.me mail/calendar is NOT counted as VPN; only vpn-specific hosts.
 */
const VPN_BRAND_HOSTS: Array<[RegExp, string]> = [
  [/mullvad/i, "Mullvad"],
  [/protonvpn|vpn-api\.proton\.me|vpn\.proton\.me/i, "ProtonVPN"],
  [/nordvpn/i, "NordVPN"],
  [/surfshark/i, "SurfShark"],
  [/privateinternetaccess|\bpia-?vpn/i, "Private Internet Access"],
  [/expressvpn/i, "ExpressVPN"],
  [/windscribe/i, "Windscribe"],
  [/\bivpn\.net/i, "IVPN"],
  [/tunnelbear/i, "TunnelBear"],
  [/cyberghost/i, "CyberGhost"],
  [/hide\.me/i, "hide.me"],
  [/tailscale/i, "Tailscale"],
  [/zerotier/i, "ZeroTier"],
  [/cloudflareclient|warp\.plus/i, "Cloudflare WARP"],
  [/riseup\.net/i, "Riseup VPN"],
  [/torproject/i, "Tor"],
];
const vpnBrand24 = new Map<string, { devices: Set<string>; hits: number }>();
/**
 * Which AI assistants the con actually uses. Keyed on app= within
 * appcat="GenAI". All-time rather than 24h, so like social-history it is kept
 * per calendar day and persisted: this run only scans yesterday and today, and
 * a day's counts must survive its raw log being gzipped or pruned. Days
 * scanned in this run replace their persisted entry; frozen days pass through.
 * Seed missed/gzipped days with seed-ai.ts.
 */
const AI_HISTORY_PATH = dataFile("ai-history.json");
const aiByDay = new Map<string, Map<string, SocialAgg>>();

function collectAi(app: string, dev: string, day: string) {
  let d = aiByDay.get(day);
  if (!d) {
    d = new Map();
    aiByDay.set(day, d);
  }
  const agg = d.get(app) ?? {
    hits: 0,
    devices: new Set<string>(),
    hosts: new Map<string, number>(),
  };
  agg.hits++;
  if (dev) agg.devices.add(dev);
  d.set(app, agg);
}
const VPN_PORTS = new Set(["51820", "1194", "500", "4500"]);
const vpnDst = new Map<
  string,
  { bytes: number; sessions: number; country: string }
>();
const BEACON_PAIR_CAP = 400_000;
let deauth24 = 0;
let deauthHour = 0;

/**
 * Long-lived sessions emit interim "update" logs (logid 0000000020) carrying
 * cumulative sentbyte/rcvdbyte plus sentdelta/rcvddelta, then a final close
 * log with cumulative totals only. Summing the cumulative fields would count
 * the same bytes many times, so:
 *  - first sighting of a delta-bearing session -> use the deltas
 *  - later sightings (interim or close) -> diff of cumulative counters
 *  - single close log with no interims -> cumulative totals (already correct)
 * Only delta-bearing sessions are tracked, so the map stays small; entries
 * are dropped on close (also guards against sessionid reuse).
 */
const sessionCum = new Map<string, { sent: number; rcvd: number }>();

for (const file of files) {
  for await (const line of fileLines(file)) {
    if (!line) continue;
    const kv = parseKv(line);
    if (!kv.date || !kv.time) continue;

    const ts = Date.parse(`${kv.date}T${kv.time}${kv.tz ?? "Z"}`);
    // Social tallies are all-time, so they collect before the 24h cutoff skip.
    if (event.privacy.socialPanel && kv.catdesc && kv.catdesc !== "N/A") {
      const socialHost =
        kv.subtype === "dns" && kv.qname
          ? kv.qname.replace(/\.$/, "").toLowerCase()
          : kv.subtype === "webfilter" && kv.hostname
            ? kv.hostname.toLowerCase()
            : null;
      if (socialHost)
        collectSocial(kv.catdesc, socialHost, kv.srcip ?? "", kv.date);
    }
    // AI tallies are all-time, so they also collect before the 24h cutoff skip.
    if (
      kv.appcat === "GenAI" &&
      kv.app &&
      kv.app !== "N/A" &&
      /^\d{4}-\d{2}-\d{2}$/.test(kv.date)
    ) {
      collectAi(kv.app, kv.srcip ?? "", kv.date);
      noteHint(`ai|${kv.app}`, `app="${kv.app}"`);
    }
    {
      const vpnHost =
        kv.subtype === "dns" && kv.qname
          ? kv.qname
          : kv.subtype === "webfilter" && kv.hostname
            ? kv.hostname
            : null;
      if (vpnHost && Number.isFinite(ts) && ts >= cutoff) {
        for (const [re, brand] of VPN_BRAND_HOSTS) {
          if (re.test(vpnHost)) {
            const e = vpnBrand24.get(brand) ?? { devices: new Set(), hits: 0 };
            e.hits++;
            if (kv.srcip) e.devices.add(kv.srcip);
            vpnBrand24.set(brand, e);
            noteHint(`vpn|${brand}`, hostQuery(vpnHost));
            break;
          }
        }
      }
    }
    // All-time per-day store also collects before the 24h cutoff skip.
    // Truncated frames can carry garbage date fragments, so validate.
    if (kv.date && /^\d{4}-\d{2}-\d{2}$/.test(kv.date)) {
      const day = dayAgg(kv.date);
      day.events++;
      if (kv.type === "event" && kv.subtype === "wireless") {
        const act = kv.action ?? "";
        if (act.startsWith("rogue-ap")) {
          if (kv.bssid) day.rogue.add(kv.bssid);
        } else if (kv.stamac && kv.stamac !== "N/A") {
          const mac = kv.stamac.toLowerCase();
          day.seen.add(mac);
          if (JOINED_ACTION.test(act)) {
            day.joined.add(mac);
            if (kv.sn) {
              let s = day.ap.get(kv.sn);
              if (!s) {
                s = new Set();
                day.ap.set(kv.sn, s);
              }
              s.add(mac);
            }
          }
        }
      } else if (
        kv.type === "traffic" &&
        kv.subtype !== "local" &&
        (kv.srcmac || kv.srcip)
      ) {
        const clientKey = kv.srcmac ?? kv.srcip;
        day.clients.add(clientKey);
        if (kv.srcssid) day.wifi.add(clientKey);
        if (Number.isFinite(ts)) {
          const b = Math.floor(ts / HIST_BIN_MS) * HIST_BIN_MS;
          let s = histClients.get(b);
          if (!s) {
            s = new Set();
            histClients.set(b, s);
          }
          s.add(clientKey);
          if (ts >= now - NOW_MS) {
            nowClients.add(clientKey);
            if (kv.srcmac) {
              const mac = kv.srcmac.toLowerCase();
              const home = staAp.get(mac);
              if (home) {
                const ap = apFleet.get(home.sn) ?? {
                  clients: new Set<string>(),
                  today: new Set<string>(),
                  recent: new Set<string>(),
                  lastSeen: 0,
                };
                ap.recent.add(mac);
                ap.today.add(mac);
                apFleet.set(home.sn, ap);
              }
            }
          }
        }
      }
    }
    if (Number.isFinite(ts)) {
      if (ts < cutoff) continue;
      firstTs = firstTs === null ? ts : Math.min(firstTs, ts);
      lastTs = lastTs === null ? ts : Math.max(lastTs, ts);
      if (ts >= hourCutoff) lastHour++;
    }

    const isTraffic = kv.type === "traffic";
    const isLocal = isTraffic && kv.subtype === "local";
    const isInterim = kv.sentdelta !== undefined || kv.rcvddelta !== undefined;
    if (isTraffic && !isLocal && !isInterim) {
      if (kv.dstport === "443") {
        if (kv.proto === "17") quic443++;
        else if (kv.proto === "6") tcp443++;
      }
      if (kv.dstip?.includes(":")) ipv6Sessions++;
      if (kv.srcmac && /^[0-9a-f]{2}:/i.test(kv.srcmac)) {
        const mac = kv.srcmac.toLowerCase();
        (parseInt(mac.slice(0, 2), 16) & 2 ? randMacs : globalMacs).add(mac);
      }
    }
    let sent = 0;
    let rcvd = 0;
    if (isTraffic) {
      const sentCum = Number(kv.sentbyte ?? 0) || 0;
      const rcvdCum = Number(kv.rcvdbyte ?? 0) || 0;
      const prevCum = kv.sessionid ? sessionCum.get(kv.sessionid) : undefined;
      if (prevCum) {
        sent = Math.max(0, sentCum - prevCum.sent);
        rcvd = Math.max(0, rcvdCum - prevCum.rcvd);
      } else if (isInterim) {
        sent = Number(kv.sentdelta ?? 0) || 0;
        rcvd = Number(kv.rcvddelta ?? 0) || 0;
      } else {
        sent = sentCum;
        rcvd = rcvdCum;
      }
      // Day totals for the all-time ASN board. The FortiGate emits interim
      // records sparsely, so a first-seen interim's delta misses everything
      // the session moved before it; the cumulative counters do not. Windows
      // keep the delta view (rate-honest), the day map takes the cumulative
      // view (total-honest).
      const sentAll = !prevCum && isInterim ? sentCum : sent;
      const rcvdAll = !prevCum && isInterim ? rcvdCum : rcvd;
      if (
        !isLocal &&
        kv.date &&
        kv.dstip &&
        !PRIVATE_IP_RE.test(kv.dstip) &&
        sentAll + rcvdAll > 0
      ) {
        const dm = dayDstIpBytes.get(kv.date) ?? new Map<string, number>();
        dm.set(kv.dstip, (dm.get(kv.dstip) ?? 0) + sentAll + rcvdAll);
        dayDstIpBytes.set(kv.date, dm);
      }
      if (kv.sessionid) {
        if (isInterim)
          sessionCum.set(kv.sessionid, { sent: sentCum, rcvd: rcvdCum });
        else if (prevCum) sessionCum.delete(kv.sessionid);
      }
      if (
        !isLocal &&
        !isInterim &&
        Number.isFinite(ts) &&
        kv.srcip &&
        kv.dstip &&
        !PRIVATE_IP_RE.test(kv.dstip)
      ) {
        if (kv.dstport && VPN_PORTS.has(kv.dstport)) {
          const e = vpnDst.get(kv.dstip) ?? {
            bytes: 0,
            sessions: 0,
            country: kv.dstcountry ?? "",
          };
          e.bytes += sent + rcvd;
          e.sessions++;
          vpnDst.set(kv.dstip, e);
        }
        const key = `${kv.srcip}|${kv.dstip}|${kv.dstport ?? "?"}`;
        let a = beaconPairs.get(key);
        if (!a && beaconPairs.size < BEACON_PAIR_CAP) {
          a = {
            n: 0,
            first: ts,
            prev: ts,
            sumGap: 0,
            sumGap2: 0,
            bytes: 0,
            srcmac: kv.srcmac ?? null,
            country: kv.dstcountry ?? "",
            service: kv.service ?? "",
          };
          beaconPairs.set(key, a);
        }
        if (a) {
          if (ts > a.prev) {
            const g = (ts - a.prev) / 1000;
            a.sumGap += g;
            a.sumGap2 += g * g;
          }
          a.n++;
          a.prev = Math.max(a.prev, ts);
          a.bytes += sent + rcvd;
        }
      }
      if (!isLocal && Number.isFinite(ts) && (sent > 0 || rcvd > 0)) {
        const b = Math.floor(ts / HIST_BIN_MS) * HIST_BIN_MS;
        const e = histBins.get(b) ?? { s: 0, r: 0 };
        e.s += sent;
        e.r += rcvd;
        histBins.set(b, e);
      }
    }

    const win =
      Number.isFinite(ts) && ts >= hourCutoff && ts <= now
        ? cur
        : Number.isFinite(ts) && ts >= prevHourCutoff && ts < hourCutoff
          ? prev
          : null;

    if (win) {
      if (isTraffic && !isLocal) {
        if (!isInterim) {
          win.sessions++;
          if (kv.action === "deny" || kv.action === "blocked") win.denies++;
          bump(win.protoCounts, protoName(kv.proto ?? ""));
        }
        const bytes = sent + rcvd;
        win.sentBytes += sent;
        win.rcvdBytes += rcvd;
        if (kv.dstcountry && kv.dstcountry !== "Reserved")
          bump(win.countryBytes, kv.dstcountry, bytes);
        if (kv.dstip && !PRIVATE_IP_RE.test(kv.dstip))
          bump(win.dstIpBytes, kv.dstip, bytes);

        const clientKey = kv.srcmac ?? kv.srcip;
        if (clientKey) {
          win.clients.add(clientKey);
          if (kv.srcssid) win.wifiClients.add(clientKey);
          if (win === cur) {
            const ssid = 
              kv.srcssid || (event.wiredInterface && kv.srcintf === event.wiredInterface ? "Wired" : null);
            if (ssid) {
              const set = ssidClients.get(ssid) ?? new Set<string>();
              set.add(clientKey);
              ssidClients.set(ssid, set);
            }
          }
        }

        if (kv.app) {
          if (bytes > 0) bump(win.appBytes, kv.app, bytes);
          const vpn = matchApp(VPN_APPS, kv.app);
          if (vpn) {
            bump(win.vpnBytes, vpn, bytes || 1);
            noteHint(`bypass|${vpn}`, `app="${kv.app}"`);
          }
          const social = event.privacy.socialPanel && matchApp(SOCIAL_APPS, kv.app);
          if (social) bump(win.socialBytes, social, bytes || 1);
        }

        if (win === cur) {
          const bin = Math.min(
            BIN_COUNT - 1,
            Math.floor((ts - hourCutoff) / BIN_MS),
          );
          binBytes[bin] += bytes;
          binSent[bin] += sent;
          binRcvd[bin] += rcvd;
          if (clientKey) {
            const t = hourTalkers.get(clientKey) ?? {
              name: kv.srcname || kv.srcip || clientKey,
              ip: kv.srcip ?? "",
              bytes: 0,
            };
            if (kv.srcname) t.name = kv.srcname;
            t.bytes += bytes;
            hourTalkers.set(clientKey, t);
          }
        }
      }
      if (kv.type === "utm") {
        if (kv.subtype === "webfilter" && kv.action !== "passthrough")
          win.webfilterBlocks++;
        if (kv.subtype === "virus") win.virusEvents++;
        if (kv.subtype === "ssl" && kv.tlsver) bump(win.tlsCounts, kv.tlsver);
        if (kv.app) {
          const vpn = matchApp(VPN_APPS, kv.app);
          if (vpn) {
            bump(win.vpnBytes, vpn, 1);
            noteHint(`bypass|${vpn}`, `app="${kv.app}"`);
          }
        }
      }
      if (kv.type === "event" && kv.subtype === "wireless") {
        if (kv.action === "rogue-ap-detected") win.rogueAps++;
        if (win === cur && kv.action === "client-ip-detected")
          hourClientIpDetected++;
      }
      if (
        kv.dhcp_msg === "Ack" &&
        kv.mac &&
        kv.hostname &&
        kv.hostname !== "N/A"
      ) {
        dhcpNames[kv.mac.toLowerCase()] = {
          name: kv.hostname,
          ip: kv.ip ?? "",
          ts,
        };
      }
    }

    // 24h rollup
    total++;
    if (kv.devname) devices.add(kv.devname);
    bump(byType, kv.subtype ? `${kv.type}/${kv.subtype}` : (kv.type ?? "unknown"));
    bump(byLevel, kv.level ?? "unknown");

    if (isTraffic && !isLocal) {
      if (!isInterim) {
        if (kv.action === "deny" || kv.action === "blocked") denies++;
        else if (kv.action === "accept" || kv.action === "close") accepts++;
        bump(topSrc, kv.srcip);
        if (kv.dstport) bump(topDstPort, kv.dstport);
        if (kv.app) bump(topApps, kv.app);
      }
      sentBytes += sent;
      rcvdBytes += rcvd;
    }

    if (isLocal && kv.srcintf === event.wanInterface && !isInterim) {
      pokeAttempts++;
      if (kv.action === "deny") pokeDenied++;
      if (Number.isFinite(ts) && ts >= hourCutoff) pokeHourAttempts++;
      if (kv.srcip) bump(pokeSrcIps, kv.srcip);
      if (kv.srccountry && kv.srccountry !== "Reserved")
        bump(pokeCountries, kv.srccountry);
      if (kv.service) bump(pokeServices, kv.service);
    }

    if (kv.type === "event" && kv.subtype === "wireless") {
      bump(wifiEvents, kv.action ?? kv.logdesc ?? "other");
      if (kv.action === "deauth") {
        deauth24++;
        if (Number.isFinite(ts) && ts >= hourCutoff) deauthHour++;
      }
      const isRogue = kv.action?.startsWith("rogue-ap") === true;
      if (
        !isRogue &&
        kv.sn &&
        kv.ap &&
        kv.ap !== "N/A" &&
        kv.ap !== kv.sn &&
        kv.ap !== kv.vap &&
        kv.ap !== kv.ssid
      )
        apNames.set(kv.sn, kv.ap);
      const sta =
        !isRogue && kv.stamac && kv.stamac !== "N/A"
          ? kv.stamac.toLowerCase()
          : null;
      if (sta) {
        if (!JOINED_ACTION.test(kv.action ?? "")) probeMacs.add(sta);
        else {
          assocMacs.add(sta);
          if (kv.sn && Number.isFinite(ts)) {
            const ap = apFleet.get(kv.sn) ?? {
              clients: new Set<string>(),
              today: new Set<string>(),
              recent: new Set<string>(),
              lastSeen: 0,
            };
            ap.clients.add(sta);
            if (isVenueToday(ts)) {
              ap.today.add(sta);
              assocToday.add(sta);
            }
            if (ts >= now - AP_ACTIVE_MS) ap.recent.add(sta);
            ap.lastSeen = Math.max(ap.lastSeen, ts);
            apFleet.set(kv.sn, ap);
            const prev = staAp.get(sta);
            if (!prev || ts >= prev.ts) staAp.set(sta, { sn: kv.sn, ts });
          }
        }
        if (kv.radioband) {
          keepBest(clientBandByMac, sta, bandLabel(kv.radioband), BAND_RANK);
          keepBest(clientPhyByMac, sta, phyLabel(kv.radioband), PHY_RANK);
        }
      } else if (!isRogue && kv.sn && Number.isFinite(ts)) {
        const ap = apFleet.get(kv.sn) ?? {
          clients: new Set<string>(),
          today: new Set<string>(),
          recent: new Set<string>(),
          lastSeen: 0,
        };
        ap.lastSeen = Math.max(ap.lastSeen, ts);
        apFleet.set(kv.sn, ap);
      }
      if (isRogue) {
        for (const rsn of [kv.sndetected, kv.snclosest]) {
          if (rsn && rsn.startsWith("FP") && Number.isFinite(ts)) {
            const ap = apFleet.get(rsn) ?? {
              clients: new Set<string>(),
              today: new Set<string>(),
              recent: new Set<string>(),
              lastSeen: 0,
            };
            ap.lastSeen = Math.max(ap.lastSeen, ts);
            apFleet.set(rsn, ap);
          }
        }
      }
      if (isRogue && kv.bssid) {
        rogueBssids.add(kv.bssid);
        if (kv.ssid && kv.ssid !== "N/A") bump(rogueSsids, kv.ssid);
        if (kv.manuf && kv.manuf !== "N/A")
          bump(rogueManufs, kv.manuf.replace(/[,.]+$/, ""));
        if (kv.channel) bump(apChannels, kv.channel);
        if (kv.radioband) bump(rogueBands, bandLabel(kv.radioband));
      }
    }
    if (kv.type === "utm" && kv.subtype === "dns" && kv.qname) {
      dnsQueries++;
      if (Number.isFinite(ts) && ts >= hourCutoff) dnsHourQueries++;
      if (kv.catdesc && kv.catdesc !== "N/A") bump(dnsCats, kv.catdesc);
      const qhost = kv.qname.replace(/\.$/, "").toLowerCase();
      bump(dnsNames, qhost);
    }
    if (kv.subtype === "anomaly") {
      anomalyTotal++;
      if (kv.attack) bump(anomalyAttacks, kv.attack);
      if (kv.srcip) bump(anomalySrcs, kv.srcip);
      if (Number.isFinite(ts)) anomalyLast = Math.max(anomalyLast ?? 0, ts);
    }
    if (kv.subtype === "webfilter") {
      if (kv.action === "blocked") wfBlocked24++;
      else wfMonitored24++;
    }
    if (kv.subtype === "ips") ipsEvents24++;
    if (kv.subtype === "virus") virusEvents24++;
    if (kv.crlevel && kv.crlevel !== "low") bump(riskLevels, kv.crlevel);
    if (
      (kv.action === "login" && kv.status === "failed") ||
      kv.logdesc?.toLowerCase().includes("login failed")
    ) {
      authFailures++;
    }
    if (kv.subtype === "system" && kv.user) adminEvents++;

    if (kv.action === "perf-stats" && Number.isFinite(ts)) {
      const wan = kv.waninfo ? parseWanBytes(kv.waninfo) : null;
      perfSamples.push({
        ts,
        cpu: Number(kv.cpu ?? 0) || 0,
        mem: Number(kv.mem ?? 0) || 0,
        sessions: Number(kv.totalsession ?? 0) || 0,
        uptime: Number(kv.sysuptime ?? 0) || 0,
        txBytes: wan?.tx ?? 0,
        rxBytes: wan?.rx ?? 0,
      });
    }
  }
}

perfSamples.sort((a, b) => a.ts - b.ts);

/** Team Cymru IP->ASN via DNS, with on-disk cache. Best effort. */
async function asnLeaderboard(
  dstIpBytes: Map<string, number>,
): Promise<Array<{ asn: string; name: string; bytes: number }> | null> {
  try {
    let cache: Record<string, { asn: string; name: string }> = {};
    try {
      cache = JSON.parse(readFileSync(ASN_CACHE_PATH, "utf8"));
    } catch {}

    const ips = [...dstIpBytes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, ASN_LOOKUP_CAP)
      .map(([ip]) => ip);

    const uncached = OFFLINE ? [] : ips.filter((ip) => !cache[ip]);
    const asnNames: Record<string, string> = {};
    for (const v of Object.values(cache)) asnNames[v.asn] = v.name;

    async function lookupIp(ip: string) {
      try {
        const rev = ip.split(".").reverse().join(".");
        const txt = await dns.resolveTxt(`${rev}.origin.asn.cymru.com`);
        const first = txt[0]?.join("") ?? "";
        const asn = first.split("|")[0]?.trim().split(" ")[0];
        if (!asn) return;
        if (!asnNames[asn]) {
          try {
            const nameTxt = await dns.resolveTxt(`AS${asn}.asn.cymru.com`);
            const parts = (nameTxt[0]?.join("") ?? "").split("|");
            const label = parts[parts.length - 1]?.trim() ?? "";
            asnNames[asn] = label.split(",")[0].trim() || `AS${asn}`;
          } catch {
            asnNames[asn] = `AS${asn}`;
          }
        }
        cache[ip] = { asn, name: asnNames[asn] };
      } catch {}
    }

    for (let i = 0; i < uncached.length; i += ASN_CONCURRENCY) {
      await Promise.all(uncached.slice(i, i + ASN_CONCURRENCY).map(lookupIp));
    }

    try {
      writeFileSync(ASN_CACHE_PATH, JSON.stringify(cache));
    } catch {}

    const byAsn = new Map<string, { name: string; bytes: number }>();
    for (const [ip, bytes] of dstIpBytes) {
      const hit = cache[ip];
      if (!hit) continue;
      const e = byAsn.get(hit.asn) ?? { name: hit.name, bytes: 0 };
      e.bytes += bytes;
      byAsn.set(hit.asn, e);
    }
    if (byAsn.size === 0) return null;
    return [...byAsn.entries()]
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .slice(0, 10)
      .map(([asn, e]) => ({ asn: `AS${asn}`, name: e.name, bytes: e.bytes }));
  } catch {
    return null;
  }
}

const asnTop = await asnLeaderboard(cur.dstIpBytes);

/**
 * All-time ASN leaderboard. Per-day totals persist to asn-history.json so a
 * day keeps its contribution after its log file rotates out of the two-day
 * scan window. Scanned days are recomputed in full each run (today stays
 * partial until midnight); unscanned days are left untouched.
 */
const ASN_HISTORY_PATH = dataFile("asn-history.json");
let asnAlltime: Array<{ asn: string; name: string; bytes: number }> | null =
  null;
try {
  for (const ipMap of dayDstIpBytes.values()) await asnLeaderboard(ipMap);
  let asnCache: Record<string, { asn: string; name: string }> = {};
  try {
    asnCache = JSON.parse(readFileSync(ASN_CACHE_PATH, "utf8"));
  } catch {}
  let hist: Record<string, Record<string, { name: string; bytes: number }>> =
    {};
  try {
    hist = JSON.parse(readFileSync(ASN_HISTORY_PATH, "utf8"));
  } catch {}
  for (const [day, ipMap] of dayDstIpBytes) {
    const byAsn: Record<string, { name: string; bytes: number }> = {};
    for (const [ip, bytes] of ipMap) {
      const hit = asnCache[ip];
      if (!hit) continue;
      const e = (byAsn[hit.asn] ??= { name: hit.name, bytes: 0 });
      e.bytes += bytes;
    }
    // The scan loop drops events past the 24h cutoff, so a finished day's
    // recomputed total shrinks as it ages out of the window. Keep whichever
    // computation saw the most bytes; a day's true total is its peak.
    const newTotal = Object.values(byAsn).reduce((s, e) => s + e.bytes, 0);
    const oldTotal = Object.values(hist[day] ?? {}).reduce(
      (s, e) => s + e.bytes,
      0,
    );
    if (newTotal >= oldTotal) hist[day] = byAsn;
  }
  writeFileSync(ASN_HISTORY_PATH, JSON.stringify(hist));
  const merged = new Map<string, { name: string; bytes: number }>();
  for (const dayTotals of Object.values(hist)) {
    for (const [asn, e] of Object.entries(dayTotals)) {
      const m = merged.get(asn) ?? { name: e.name, bytes: 0 };
      m.bytes += e.bytes;
      merged.set(asn, m);
    }
  }
  if (merged.size > 0) {
    asnAlltime = [...merged.entries()]
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .slice(0, 12)
      .map(([asn, e]) => ({ asn: `AS${asn}`, name: e.name, bytes: e.bytes }));
  }
} catch {}

const mbps = (bytes: number, seconds: number) => (bytes * 8) / seconds / 1e6;

function withTrend(
  curMap: Map<string, number>,
  prevMap: Map<string, number>,
  n: number,
): Array<[string, number, Trend]> {
  return top(curMap, n).map(([k, v]) => [k, v, trend(v, prevMap.get(k) ?? 0)]);
}

function pctList(
  curMap: Map<string, number>,
  prevMap: Map<string, number>,
  n: number,
): Array<[string, number, Trend]> {
  const totalCur = [...curMap.values()].reduce((s, v) => s + v, 0);
  const totalPrev = [...prevMap.values()].reduce((s, v) => s + v, 0) || 1;
  if (totalCur === 0) return [];
  return top(curMap, n).map(([k, v]) => [
    k,
    Math.round((v / totalCur) * 100),
    trend(v / totalCur, (prevMap.get(k) ?? 0) / totalPrev),
  ]);
}

/**
 * The moment the network first shipped a log, persisted across runs via the
 * previous telemetry.json so it survives the 24h window sliding past it.
 */
let liveSince = firstTs;
try {
  const prior = JSON.parse(readFileSync(OUT_PATH, "utf8"));
  const p = Date.parse(prior?.totals?.network_live_since ?? "");
  if (Number.isFinite(p)) liveSince = liveSince === null ? p : Math.min(liveSince, p);
} catch {}

const online = lastTs !== null && now - lastTs < 10 * 60 * 1000;
const hourBytes = cur.sentBytes + cur.rcvdBytes;

/**
 * Full-history bins persisted across runs. Bins fully inside the current 24h
 * window are recomputed fresh (including zero-traffic bins, which are real
 * quiet time, not gaps); older bins are frozen as last written, which is how
 * history survives log pruning and gzip rotation.
 */
let storedBins: Record<string, [number, number, number?]> = {};
try {
  storedBins = JSON.parse(readFileSync(HISTORY_PATH, "utf8")).bins ?? {};
} catch {}
if (liveSince !== null) {
  const firstFullBin =
    Math.ceil(Math.max(cutoff, 0) / HIST_BIN_MS) * HIST_BIN_MS;
  const start = Math.max(
    firstFullBin,
    Math.floor(liveSince / HIST_BIN_MS) * HIST_BIN_MS,
  );
  for (let b = start; b <= (FINAL ? (lastTs ?? 0) : now); b += HIST_BIN_MS) {
    const e = histBins.get(b);
    storedBins[String(b)] = [e?.s ?? 0, e?.r ?? 0, histClients.get(b)?.size ?? 0];
  }
  try {
    writeFileSync(HISTORY_PATH, JSON.stringify({ bins: storedBins }));
  } catch {}
}

// keep only entries young enough for a live lease (7 days, matches FortiGate)
// (the archive keeps every name the conference saw)
const LEASE_MS = FINAL ? Infinity : 7 * 24 * 60 * 60 * 1000;
for (const [mac, e] of Object.entries(dhcpNames)) {
  if (now - e.ts > LEASE_MS) delete dhcpNames[mac];
}
try {
  writeFileSync(DHCP_NAMES_PATH, JSON.stringify(dhcpNames));
  {
    const staCut = now - LEASE_MS;
    const staOut: Record<string, { sn: string; ts: number }> = {};
    for (const [mac, v] of staAp) if (v.ts >= staCut) staOut[mac] = v;
    writeFileSync(STA_AP_PATH, JSON.stringify(staOut));
  }
} catch {}
const historyOut = Object.entries(storedBins)
  .map(([b, [s, r, c]]): [number, number, number, number] => [
    Number(b),
    s,
    r,
    c ?? 0,
  ])
  .sort((a, b) => a[0] - b[0]);

function fmtUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts: string[] = [];
  if (d) parts.push(`${d} day${d === 1 ? "" : "s"}`);
  if (h) parts.push(`${h} hour${h === 1 ? "" : "s"}`);
  parts.push(`${m} minute${m === 1 ? "" : "s"}`);
  return parts.join(", ");
}

/**
 * Device health plus the authoritative uplink counters. Consecutive perf-stats
 * samples give real uplink byte deltas, no session-log reconstruction needed.
 * A negative delta means the box rebooted and its counters reset, so those
 * gaps are skipped instead of counted as an enormous spike.
 */
const latestPerf = perfSamples[perfSamples.length - 1] ?? null;
let wanTx = 0;
let wanRx = 0;
let peakWanMbps = 0;
for (let i = 1; i < perfSamples.length; i++) {
  const a = perfSamples[i - 1];
  const b = perfSamples[i];
  const dt = (b.ts - a.ts) / 1000;
  const dTx = b.txBytes - a.txBytes;
  const dRx = b.rxBytes - a.rxBytes;
  if (dt <= 0 || dTx < 0 || dRx < 0) continue;
  wanTx += dTx;
  wanRx += dRx;
  const m = ((dTx + dRx) * 8) / dt / 1e6;
  if (m > peakWanMbps) peakWanMbps = m;
}

const device = latestPerf
  ? {
      sampled_at: new Date(latestPerf.ts).toISOString(),
      cpu_pct: latestPerf.cpu,
      mem_pct: latestPerf.mem,
      sessions: latestPerf.sessions,
      peak_sessions: Math.max(...perfSamples.map((p) => p.sessions)),
      peak_cpu_pct: Math.max(...perfSamples.map((p) => p.cpu)),
      uptime_seconds: latestPerf.uptime,
      uptime_human: fmtUptime(latestPerf.uptime),
      wan_tx_bytes: wanTx,
      wan_rx_bytes: wanRx,
      peak_mbps: Number(peakWanMbps.toFixed(2)),
      samples: perfSamples.length,
    }
  : null;

function pctOf(map: Map<string, number>, n: number): Array<[string, number]> {
  const sum = [...map.values()].reduce((s, v) => s + v, 0);
  if (sum === 0) return [];
  return top(map, n).map(([k, v]): [string, number] => [
    k,
    Math.round((v / sum) * 100),
  ]);
}

/**
 * Collapse the per-MAC best-radio maps into percentages of unique clients, so
 * one chatty roaming laptop cannot skew the radio mix.
 */
function pctOfMacs(map: Map<string, string>, rank: string[]) {
  const counts = new Map<string, number>();
  for (const v of map.values()) bump(counts, v);
  const ordered = [...counts.entries()].sort(
    (a, b) => rank.indexOf(b[0]) - rank.indexOf(a[0]),
  );
  const sum = map.size || 1;
  return ordered.map(([k, v]): [string, number] => [
    k,
    Math.round((v / sum) * 100),
  ]);
}

type AlltimePersist = Record<string, AlltimeDay>;
let alltimeHist: AlltimePersist = {};
try {
  alltimeHist = JSON.parse(readFileSync(ALLTIME_PATH, "utf8"));
} catch {}
for (const [day, d] of alltimeByDay) {
  if (!scannedDays.has(day)) continue;
  alltimeHist[day] = {
    joined: [...d.joined],
    seen: [...d.seen],
    rogue: [...d.rogue],
    clients: [...d.clients],
    wifi: [...d.wifi],
    events: d.events,
    ap: Object.fromEntries([...d.ap].map(([sn, s]) => [sn, [...s]])),
  };
}
try {
  writeFileSync(ALLTIME_PATH, JSON.stringify(alltimeHist));
} catch {}

const allJoined = new Set<string>();
const allSeen = new Set<string>();
const allRogue = new Set<string>();
const allClients = new Set<string>();
const allWifi = new Set<string>();
let allEvents = 0;
const allApClients = new Map<string, Set<string>>();
for (const d of Object.values(alltimeHist)) {
  for (const m of d.joined) allJoined.add(m);
  for (const m of d.seen) allSeen.add(m);
  for (const m of d.rogue) allRogue.add(m);
  for (const m of d.clients) allClients.add(m);
  for (const m of d.wifi) allWifi.add(m);
  allEvents += d.events ?? 0;
  for (const [sn, macs] of Object.entries(d.ap ?? {})) {
    let s = allApClients.get(sn);
    if (!s) {
      s = new Set();
      allApClients.set(sn, s);
    }
    for (const m of macs) s.add(m);
  }
}
const alltimeSince = Object.keys(alltimeHist).sort()[0] ?? null;

/**
 * The daybook: one row per UTC day of the conference, from the all-time
 * store plus the persisted history bins (peak attendance, bytes).
 */
const daybook = Object.entries(alltimeHist)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([day, d]) => {
    const dayStart = Date.parse(`${day}T00:00:00Z`);
    const dayEnd = dayStart + 86_400_000;
    let peak = 0;
    let down = 0;
    let up = 0;
    for (const [b, arr] of Object.entries(storedBins)) {
      const t = Number(b);
      if (t < dayStart || t >= dayEnd) continue;
      down += arr[1] ?? 0;
      up += arr[0] ?? 0;
      if ((arr[2] ?? 0) > peak) peak = arr[2] ?? 0;
    }
    return {
      day,
      clients: d.clients.length,
      joined: d.joined.length,
      events: d.events ?? 0,
      rogues: d.rogue.length,
      peak_attendance: peak,
      down_bytes: down,
      up_bytes: up,
    };
  });

const wireless = {
  client_bands: pctOfMacs(clientBandByMac, BAND_RANK),
  client_phys: pctOfMacs(clientPhyByMac, PHY_RANK),
  clients_associated: assocMacs.size,
  clients_associated_total: allJoined.size,
  clients_joined_today: assocToday.size,
  clients_probing_only: [...probeMacs].filter((m) => !assocMacs.has(m)).length,
  clients_probing_only_total: [...allSeen].filter((m) => !allJoined.has(m))
    .length,
  alltime_since: alltimeSince,
  ssid_clients: [...ssidClients.entries()]
    .map(([ssid, set]): [string, number] => [ssid, set.size])
    .sort((a, b) => b[1] - a[1]),
  deauth_24h: deauth24,
  deauth_hour: deauthHour,
  rogue_aps_unique: rogueBssids.size,
  rogue_aps_unique_total: allRogue.size,
  rogue_bands: pctOf(rogueBands, 4),
  rogue_top_ssids: top(rogueSsids, 8),
  rogue_top_manufs: top(rogueManufs, 8),
  busiest_channels: top(apChannels, 8),
};

const privacyOut = {
  mac_randomized: randMacs.size,
  mac_global: globalMacs.size,
  mac_randomized_pct: Math.round(
    (100 * randMacs.size) / Math.max(1, randMacs.size + globalMacs.size),
  ),
  quic_443: quic443,
  tcp_443: tcp443,
  quic_pct: Math.round((100 * quic443) / Math.max(1, quic443 + tcp443)),
  ipv6_sessions: ipv6Sessions,
};

const dnsOut = {
  queries_24h: dnsQueries,
  queries_hour: dnsHourQueries,
  top_categories: top(dnsCats, 8),
  top_names: top(dnsNames, 12),
};

/** Dating/adult leaderboards ranked by unique devices, hits as tiebreak. */
function socialRows(map: Map<string, SocialAgg>) {
  return [...map.entries()]
    .map(([name, a]) => {
      let host: string | null = null;
      let hostN = 0;
      for (const [h, n] of a.hosts)
        if (n > hostN) {
          host = h;
          hostN = n;
        }
      return {
        name,
        devices: a.devices.size,
        hits: a.hits,
        hunt: host,
      };
    })
    .sort((x, y) => y.devices - x.devices || y.hits - x.hits)
    .slice(0, 8);
}
type PersistBrand = {
  hits: number;
  devices: string[];
  hosts?: Record<string, number>;
};
type PersistDay = {
  dating: Record<string, PersistBrand>;
  adult: Record<string, PersistBrand>;
};
let socialHist: Record<string, PersistDay> = {};
try {
  socialHist = JSON.parse(readFileSync(SOCIAL_HISTORY_PATH, "utf8"));
} catch {}
const dumpKind = (m: Map<string, SocialAgg>) =>
  Object.fromEntries(
    [...m].map(([b, a]) => [
      b,
      {
        hits: a.hits,
        devices: [...a.devices],
        hosts: Object.fromEntries(a.hosts),
      },
    ]),
  );
for (const [day, d] of socialByDay) {
  if (!scannedDays.has(day)) continue;
  socialHist[day] = { dating: dumpKind(d.dating), adult: dumpKind(d.adult) };
}
try {
  writeFileSync(SOCIAL_HISTORY_PATH, JSON.stringify(socialHist));
} catch {}
const datingAll = new Map<string, SocialAgg>();
const adultAll = new Map<string, SocialAgg>();
for (const day of Object.keys(socialHist)) {
  for (const [kind, target] of [
    ["dating", datingAll],
    ["adult", adultAll],
  ] as const) {
    for (const [brand, v] of Object.entries(socialHist[day]?.[kind] ?? {})) {
      const agg = target.get(brand) ?? {
        hits: 0,
        devices: new Set<string>(),
        hosts: new Map<string, number>(),
      };
      agg.hits += v.hits;
      for (const dev of v.devices) agg.devices.add(dev);
      for (const [h, n] of Object.entries(v.hosts ?? {}))
        agg.hosts.set(h, (agg.hosts.get(h) ?? 0) + n);
      target.set(brand, agg);
    }
  }
}
// Off means not published at all, not just hidden on the page.
const socialOut = event.privacy.socialPanel
  ? {
      since: Object.keys(socialHist).sort()[0] ?? null,
      dating: socialRows(datingAll),
      adult: socialRows(adultAll),
    }
  : { since: null, dating: [], adult: [] };

/**
 * AP fleet vs capacity. "hot" flags an active AP with too many unique
 * clients in the last 15 minutes (event.hotAccessPoint, about what one
 * access point can carry): the deploy-another-AP signal. Hotness deliberately
 * ignores the 24h unique count: an AP by a doorway sees every badge walk
 * past over a day and would read hot forever on cumulative footfall.
 */
const apActiveCut = now - AP_ACTIVE_MS;
const apRows = [...apFleet.entries()]
  .map(([sn, a]) => ({
    sn,
    name: apNames.get(sn) ?? null,
    clients_now: a.recent.size,
    clients_today: a.today.size,
    clients_24h: a.clients.size,
    clients_total: allApClients.get(sn)?.size ?? a.clients.size,
    active: a.lastSeen >= apActiveCut || a.recent.size > 0,
    online: a.lastSeen >= now - AP_ONLINE_MS || a.recent.size > 0,
  }))
  .sort((a, b) => b.clients_now - a.clients_now || b.clients_24h - a.clients_24h);
const activeLoads = apRows
  .filter((r) => r.active)
  .map((r) => r.clients_now)
  .sort((a, b) => a - b);
const medianLoad = activeLoads.length
  ? activeLoads[Math.floor(activeLoads.length / 2)]
  : 0;
const apsOut = {
  capacity: AP_CAPACITY,
  seen_24h: apRows.length,
  active: apRows.filter((r) => r.active).length,
  online: apRows.filter((r) => r.online).length,
  with_clients: apRows.filter((r) => r.clients_now > 0).length,
  median_active_load: medianLoad,
  fleet: apRows.map((r) => ({
    ...r,
    hot: r.online && r.clients_now > event.hotAccessPoint,
  })),
};

/** The hostname wall: chosen DHCP names only, factory defaults and our own gear left out. */
const wallSeen = new Set<string>();
const wall: Array<{ name: string; ts: number }> = [];
for (const v of Object.values(dhcpNames)) {
  const n = v.name.trim();
  if (!n || isDefaultName(n)) continue;
  const key = n.toLowerCase();
  if (wallSeen.has(key)) continue;
  wallSeen.add(key);
  wall.push({ name: n, ts: v.ts });
}
wall.sort((a, b) => b.ts - a.ts);
const hostnameWall = {
  unique_names_total: new Set(
    Object.values(dhcpNames).map((v) => v.name.toLowerCase()),
  ).size,
  chosen: wall.slice(0, 48).map((w) => w.name),
};

/**
 * Most nomadic devices: unique APs each client MAC associated through since
 * power-on (from the all-time per-AP store). Names come from DHCP leases;
 * only chosen names are shown, factory defaults stay anonymous counts.
 */
const apsByMac = new Map<string, Set<string>>();
for (const [sn, macs] of allApClients) {
  for (const m of macs) {
    let s = apsByMac.get(m);
    if (!s) {
      s = new Set();
      apsByMac.set(m, s);
    }
    s.add(sn);
  }
}
const dhcpByMac = new Map(
  Object.entries(dhcpNames).map(([m, v]) => [m.toLowerCase(), v.name]),
);
const namedRoamers = [...apsByMac.entries()]
  .map(([mac, s]) => ({
    name: dhcpByMac.get(mac) ?? null,
    aps: s.size,
  }))
  .filter(
    (r) =>
      r.aps >= 3 &&
      r.name &&
      r.name.trim() &&
      !isDefaultName(r.name),
  )
  .sort((a, b) => b.aps - a.aps)
  .slice(0, 6)
  .map((r) => ({ name: r.name!.trim(), aps: r.aps }));
const roamersOut = {
  multi_ap_3plus: [...apsByMac.values()].filter((s) => s.size >= 3).length,
  multi_ap_5plus: [...apsByMac.values()].filter((s) => s.size >= 5).length,
  top_named: namedRoamers,
};

/** Resolve ASN org names for a handful of IPs via Team Cymru DNS, cached. */
async function resolveAsns(
  ips: string[],
): Promise<Record<string, { asn: string; name: string }>> {
  let cache: Record<string, { asn: string; name: string }> = {};
  try {
    cache = JSON.parse(readFileSync(ASN_CACHE_PATH, "utf8"));
  } catch {}
  const missing = OFFLINE ? [] : ips.filter((ip) => !cache[ip]);
  await Promise.all(
    missing.slice(0, 16).map(async (ip) => {
      try {
        const rev = ip.split(".").reverse().join(".");
        const txt = await dns.resolveTxt(`${rev}.origin.asn.cymru.com`);
        const asn = (txt[0]?.join("") ?? "").split("|")[0]?.trim().split(" ")[0];
        if (!asn) return;
        let name = `AS${asn}`;
        try {
          const nameTxt = await dns.resolveTxt(`AS${asn}.asn.cymru.com`);
          const parts = (nameTxt[0]?.join("") ?? "").split("|");
          name = (parts[parts.length - 1]?.trim() ?? "").split(",")[0].trim() || name;
        } catch {}
        cache[ip] = { asn, name };
      } catch {}
    }),
  );
  try {
    writeFileSync(ASN_CACHE_PATH, JSON.stringify(cache));
  } catch {}
  return cache;
}

/**
 * Beacon scoring: enough repetitions, sustained for 45+ minutes, cadence
 * between 15s and 1h, and inter-session gaps with a coefficient of variation
 * under 0.5 (metronomic). Ranked by repetitions weighted by regularity.
 */
const beaconCandidates = [...beaconPairs.entries()]
  .flatMap(([key, a]) => {
    if (a.n < 6) return [];
    const spanS = (a.prev - a.first) / 1000;
    if (spanS < 30 * 60) return [];
    const gaps = a.n - 1;
    if (gaps < 5) return [];
    const mean = a.sumGap / gaps;
    if (mean < 10 || mean > 3600) return [];
    const variance = Math.max(0, a.sumGap2 / gaps - mean * mean);
    const cv = Math.sqrt(variance) / mean;
    // deliberate C2 jitter shows up as cv well above metronomic, so admit up
    // to 0.9 and label the tier instead of gating hard on periodicity
    if (cv > 0.9) return [];
    const [srcip, dstip, dstport] = key.split("|");
    return [
      {
        srcip,
        dstip,
        dstport,
        service: a.service,
        country: a.country,
        n: a.n,
        period_s: Math.round(mean),
        regularity_cv: Number(cv.toFixed(2)),
        tier: cv < 0.3 ? "metronomic" : cv < 0.6 ? "regular" : "jittered",
        bytes: a.bytes,
        span_h: Number((spanS / 3600).toFixed(1)),
        srcmac: a.srcmac,
        score: a.n / (cv + 0.05),
      },
    ];
  })
  .sort((a, b) => b.score - a.score);
const beaconTop = beaconCandidates.slice(0, 10);

/**
 * Correlation by source. One host holding a steady cadence to one destination
 * is ordinary. The same host doing it to dozens of destinations across many
 * networks and countries is a different animal, and the shape tells you which:
 * a VPN client scoring exit nodes, a monitoring probe, a scanner, or something
 * that genuinely wants a look. Published because reading a single beacon row
 * in isolation is exactly how we mistook a PIA client for C2 on Friday night.
 */
const beaconBySrc = new Map<
  string,
  {
    dsts: Set<string>;
    ports: Set<string>;
    countries: Set<string>;
    calls: number;
    bytes: number;
    tight: number;
    srcmac: string | null;
    topDsts: string[];
  }
>();
for (const b of beaconCandidates) {
  const e = beaconBySrc.get(b.srcip) ?? {
    dsts: new Set<string>(),
    ports: new Set<string>(),
    countries: new Set<string>(),
    calls: 0,
    bytes: 0,
    tight: 0,
    srcmac: b.srcmac,
    topDsts: [],
  };
  e.dsts.add(b.dstip);
  if (b.dstport && b.dstport !== "?") e.ports.add(b.dstport);
  if (b.country && b.country !== "Reserved") e.countries.add(b.country);
  e.calls += b.n;
  e.bytes += b.bytes;
  if (b.regularity_cv < 0.6) e.tight++;
  if (e.topDsts.length < 4) e.topDsts.push(b.dstip);
  e.srcmac = e.srcmac ?? b.srcmac;
  beaconBySrc.set(b.srcip, e);
}
const beaconSrcRows = [...beaconBySrc.entries()]
  .filter(([, e]) => e.dsts.size >= 3)
  .sort((a, b) => b[1].dsts.size - a[1].dsts.size || b[1].calls - a[1].calls)
  .slice(0, 8);
const corrAsnCache = await resolveAsns(
  beaconSrcRows.flatMap(([, e]) => e.topDsts).slice(0, 40),
);
const beaconSources = beaconSrcRows.map(([srcip, e]) => ({
  srcip,
  name: e.srcmac ? (dhcpByMac.get(e.srcmac.toLowerCase()) ?? null) : null,
  destinations: e.dsts.size,
  countries: e.countries.size,
  ports: [...e.ports].slice(0, 4),
  calls: e.calls,
  bytes: e.bytes,
  tight: e.tight,
  networks: [
    ...new Set(
      e.topDsts
        .map((ip) => corrAsnCache[ip]?.name?.split(" - ")[0])
        .filter((n): n is string => Boolean(n)),
    ),
  ].slice(0, 3),
}));

const beaconAsnCache = await resolveAsns(beaconTop.map((b) => b.dstip));
const beaconsOut = {
  pairs_analyzed: beaconPairs.size,
  candidates: beaconCandidates.length,
  top: beaconTop.map(({ score, srcmac, ...b }) => ({
    ...b,
    src_name: srcmac ? (dhcpByMac.get(srcmac.toLowerCase()) ?? null) : null,
    asn: beaconAsnCache[b.dstip]?.name ?? null,
  })),
  sources: beaconSources,
};

const vpnEndpointCache = await resolveAsns(
  [...vpnDst.entries()]
    .sort((a, b) => b[1].bytes - a[1].bytes)
    .slice(0, 16)
    .map(([ip]) => ip),
);
const vpnAsnAgg = new Map<
  string,
  {
    bytes: number;
    sessions: number;
    countries: Set<string>;
    /** heaviest endpoint IP in this network, so the row can link to real logs */
    topIp: string;
    topBytes: number;
  }
>();
for (const [ip, e] of vpnDst) {
  const owner = vpnEndpointCache[ip]?.name ?? null;
  if (!owner) continue;
  const a = vpnAsnAgg.get(owner) ?? {
    bytes: 0,
    sessions: 0,
    countries: new Set<string>(),
    topIp: ip,
    topBytes: 0,
  };
  a.bytes += e.bytes;
  a.sessions += e.sessions;
  if (e.bytes >= a.topBytes) {
    a.topBytes = e.bytes;
    a.topIp = ip;
  }
  if (e.country && e.country !== "Reserved") a.countries.add(e.country);
  vpnAsnAgg.set(owner, a);
}
let aiHist: Record<
  string,
  Record<string, { hits: number; devices: string[] }>
> = {};
try {
  aiHist = JSON.parse(readFileSync(AI_HISTORY_PATH, "utf8"));
} catch {}
for (const [day, apps] of aiByDay) {
  if (!scannedDays.has(day)) continue;
  aiHist[day] = Object.fromEntries(
    [...apps].map(([app, a]) => [
      app,
      { hits: a.hits, devices: [...a.devices] },
    ]),
  );
}
try {
  writeFileSync(AI_HISTORY_PATH, JSON.stringify(aiHist));
} catch {}
const aiAll = new Map<string, { hits: number; devices: Set<string> }>();
for (const day of Object.keys(aiHist)) {
  for (const [app, v] of Object.entries(aiHist[day] ?? {})) {
    const agg = aiAll.get(app) ?? { hits: 0, devices: new Set<string>() };
    agg.hits += v.hits;
    for (const d of v.devices ?? []) agg.devices.add(d);
    aiAll.set(app, agg);
  }
}
const aiDays = Object.keys(aiHist).sort();
const aiOut = {
  since: aiDays[0] ?? null,
  total_hits: [...aiAll.values()].reduce((s, e) => s + e.hits, 0),
  total_devices: new Set([...aiAll.values()].flatMap((e) => [...e.devices]))
    .size,
  apps: [...aiAll.entries()]
    .map(([name, e]) => ({
      name,
      devices: e.devices.size,
      hits: e.hits,
      hunt: topHint(`ai|${name}`) ?? `app="${name}"`,
    }))
    .sort((a, b) => b.hits - a.hits || b.devices - a.devices)
    .slice(0, 10),
};
const vpnOut = {
  companies: [...vpnBrand24.entries()]
    .map(([name, e]) => ({
      name,
      devices: e.devices.size,
      hits: e.hits,
      hunt: topHint(`vpn|${name}`),
    }))
    .sort((a, b) => b.devices - a.devices || b.hits - a.hits)
    .slice(0, 10),
  endpoints: [...vpnAsnAgg.entries()]
    .map(([name, a]) => ({
      name: name.split(" - ")[0],
      bytes: a.bytes,
      sessions: a.sessions,
      countries: [...a.countries].slice(0, 3),
      hunt: `dstip=${a.topIp} `,
    }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 8),
  tunnel_sessions: [...vpnDst.values()].reduce((s, e) => s + e.sessions, 0),
  tunnel_bytes: [...vpnDst.values()].reduce((s, e) => s + e.bytes, 0),
};

/** Who is knocking on the gateway itself (local-in from the uplink). */
const gatewayOut = {
  attempts_24h: pokeAttempts,
  attempts_1h: pokeHourAttempts,
  denied_24h: pokeDenied,
  unique_sources_24h: pokeSrcIps.size,
  top_countries: top(pokeCountries, 8),
  top_services: top(pokeServices, 10),
  top_sources: top(pokeSrcIps, 8),
};

// current rate: the last five complete one-minute bins (newest bin is partial)
const nowSent = binSent
  .slice(BIN_COUNT - 6, BIN_COUNT - 1)
  .reduce((a, b) => a + b, 0);
const nowRcvd = binRcvd
  .slice(BIN_COUNT - 6, BIN_COUNT - 1)
  .reduce((a, b) => a + b, 0);

const telemetry = {
  generated_at: new Date(now).toISOString(),
  window_hours: 24,
  last_hour: {
    start: new Date(hourCutoff).toISOString(),
    end: new Date(now).toISOString(),
    bin_minutes: 1,
    online,
    mbps_bins: binBytes.map((b) => Number(mbps(b, BIN_MS / 1000).toFixed(2))),
    avg_mbps: Number(mbps(hourBytes, 3600).toFixed(2)),
    now_mbps: Number(mbps(nowSent + nowRcvd, 300).toFixed(2)),
    now_down_mbps: Number(mbps(nowRcvd, 300).toFixed(2)),
    now_up_mbps: Number(mbps(nowSent, 300).toFixed(2)),
    down_mbps: Number(mbps(cur.rcvdBytes, 3600).toFixed(2)),
    up_mbps: Number(mbps(cur.sentBytes, 3600).toFixed(2)),
    total_bytes: hourBytes,
    sessions: cur.sessions,
    denies: cur.denies,
    clients: cur.clients.size,
    clients_now_15m: nowClients.size,
    clients_trend: trend(cur.clients.size, prev.clients.size),
    wifi_clients: cur.wifiClients.size,
    rogue_aps_detected: cur.rogueAps,
    client_ip_detected: hourClientIpDetected,
    top_apps_bytes: top(cur.appBytes, 9),
    top_talkers: [...hourTalkers.entries()]
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .slice(0, 10)
      .map(([key, t]) => ({
        name:
          t.name !== t.ip ? t.name : (dhcpNames[key.toLowerCase()]?.name ?? t.name),
        ip: t.ip,
        bytes: t.bytes,
      })),
  },
  history: {
    bin_minutes: HIST_BIN_MS / 60000,
    since: liveSince ? new Date(liveSince).toISOString() : null,
    bins: historyOut,
  },
  device,
  wireless,
  dns: dnsOut,
  privacy: privacyOut,
  social: socialOut,
  ai: aiOut,
  /** derived label -> raw log query, for panels whose labels are rollups */
  hints: Object.fromEntries(
    [...hintCounts.keys()]
      .map((label) => [label, topHint(label)] as const)
      .filter((e): e is readonly [string, string] => Boolean(e[1])),
  ),
  security_24h: {
    anomalies: {
      total: anomalyTotal,
      by_attack: top(anomalyAttacks, 8),
      top_srcs: top(anomalySrcs, 5),
      last: anomalyLast ? new Date(anomalyLast).toISOString() : null,
    },
    webfilter: { blocked: wfBlocked24, monitored: wfMonitored24 },
    ips_events: ipsEvents24,
    virus_events: virusEvents24,
    risk_levels: [...riskLevels.entries()].sort((a, b) => b[1] - a[1]),
  },
  aps: apsOut,
  roamers: roamersOut,
  daybook,
  beacons: beaconsOut,
  vpn: vpnOut,
  hostnames: hostnameWall,
  gateway: gatewayOut,
  stats: {
    protocols: pctList(cur.protoCounts, prev.protoCounts, 4),
    apps: withTrend(cur.appBytes, prev.appBytes, 10),
    countries: {
      count: cur.countryBytes.size,
      top: withTrend(cur.countryBytes, prev.countryBytes, 8),
    },
    export_control: [...cur.countryBytes.entries()]
      .filter(([c]) => EXPORT_CONTROL_COUNTRIES.has(c))
      .sort((a, b) => b[1] - a[1])
      .map(([c, v]) => [c, v, trend(v, prev.countryBytes.get(c) ?? 0)]) as Array<
      [string, number, Trend]
    >,
    vpn_bypass: pctList(cur.vpnBytes, prev.vpnBytes, 10),
    social: pctList(cur.socialBytes, prev.socialBytes, 8),
    security: {
      webfilter_blocks: cur.webfilterBlocks,
      virus_events: cur.virusEvents,
      rogue_aps: cur.rogueAps,
      denies: cur.denies,
    },
    asn_top: asnTop,
    asn_top_alltime: asnAlltime,
    tls_versions: pctList(cur.tlsCounts, prev.tlsCounts, 5),
  },
  totals: {
    events: total,
    events_alltime: allEvents,
    events_last_hour: lastHour,
    clients_total: allClients.size,
    wifi_clients_total: allWifi.size,
    devices: [...devices].sort(),
    first_event: firstTs ? new Date(firstTs).toISOString() : null,
    last_event: lastTs ? new Date(lastTs).toISOString() : null,
    network_live_since: liveSince ? new Date(liveSince).toISOString() : null,
  },
  traffic: {
    accepts,
    denies,
    sent_bytes: sentBytes,
    rcvd_bytes: rcvdBytes,
    top_sources: top(topSrc, 10),
    top_dst_ports: top(topDstPort, 10),
    top_apps: top(topApps, 10),
  },
  events: {
    by_type: top(byType, 15),
    by_level: [...byLevel.entries()].sort((a, b) => b[1] - a[1]),
    wifi: top(wifiEvents, 10),
    auth_failures: authFailures,
    admin_system_events: adminEvents,
  },
};

/**
 * The archive's version: one window over the whole conference, nothing that
 * says "now", and the totals the pages show once `conference_final` is set.
 */
function finalize(t: typeof telemetry) {
  const quiet = {
    ...t.last_hour,
    online: false,
    mbps_bins: [] as number[],
    avg_mbps: 0,
    now_mbps: 0,
    now_down_mbps: 0,
    now_up_mbps: 0,
    down_mbps: 0,
    up_mbps: 0,
    total_bytes: 0,
    sessions: 0,
    denies: 0,
    clients: 0,
    clients_now_15m: 0,
    clients_trend: "flat" as const,
    wifi_clients: 0,
    rogue_aps_detected: 0,
    client_ip_detected: 0,
    top_apps_bytes: [],
    top_talkers: [],
  };
  const pairs = (rows: Array<[string, number, Trend]>) =>
    rows.map(([k, v]): [string, number] => [k, v]);
  const bytes = daybook.reduce((s, d) => s + d.down_bytes + d.up_bytes, 0);
  const days = [...onDisk.keys()];
  return {
    ...t,
    conference_final: true,
    conference_scope: `All collected firewall and wireless data, ${days[0]} through ${days.at(-1)} UTC`,
    source_files: files.map((f) => f.split("/").pop()),
    last_hour: quiet,
    aps: {
      ...t.aps,
      active: 0,
      online: 0,
      with_clients: t.aps.fleet.filter((a) => a.clients_total > 0).length,
      fleet: t.aps.fleet
        .map((a) => ({ ...a, clients_now: 0, active: false, online: false, hot: false }))
        .sort((a, b) => b.clients_total - a.clients_total),
    },
    daybook_total_bytes: bytes,
    daybook_peak_attendance: Math.max(0, ...daybook.map((d) => d.peak_attendance)),
    gateway: { ...t.gateway, attempts_1h: 0 },
    stats: {
      ...t.stats,
      protocols: pairs(t.stats.protocols),
      apps: pairs(t.stats.apps),
      countries: { count: t.stats.countries.count, top: pairs(t.stats.countries.top) },
      tls_versions: pairs(t.stats.tls_versions),
    },
    totals: { ...t.totals, events_last_hour: 0 },
    traffic: { ...t.traffic, conference_bytes: bytes, conference_sessions: cur.sessions },
  };
}

const tmp = `${OUT_PATH}.tmp`;
writeFileSync(tmp, JSON.stringify(FINAL ? finalize(telemetry) : telemetry));
renameSync(tmp, OUT_PATH);
console.log(
  `[analyze] ${total} events (${lastHour} last hour) from ${files.length} file(s), ` +
    `asn=${asnTop ? asnTop.length : "skip"} perf=${perfSamples.length} ` +
    `dns=${dnsQueries} rogue=${rogueBssids.size} -> telemetry.json`,
);
