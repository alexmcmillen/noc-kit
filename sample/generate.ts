/**
 * Writes two days of made-up FortiOS logs for the made-up conference in
 * event/. Same output every time. Nothing in it comes from a real network:
 * outside addresses are from the ranges reserved for documentation, and
 * outside names end in .example.
 *
 *   bun run sample        writes data/logs/fortios-2030-05-18.log.gz and -19
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { maskLine } from "../collector/mask";
import { event } from "../event/config";
import { LOG_DIR, ROOT } from "../lib/paths";

/** Masking needs a key. A real one is secret, this one only covers made-up names. */
const SAMPLE_KEY = "noc-kit sample conference, not a secret";
const DEVICES = 160;
const MIN = 60_000;

let seed = 26_2030;
function rnd(): number {
  // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const hex = (n: number) => Array.from({ length: n }, () => int(0, 255).toString(16).padStart(2, "0"));

const OWNERS = "ada rook tilde mock pixelle quill sprocket fern gizmo waffle otto juniper".split(" ");
const KINDS = ["iPhone", "iPhone", "MacBookPro", "Pixel-9", "DESKTOP-SAMPLE", "Watch"];
const BANDS = ["802.11be (6G)", "802.11ax (5G)", "802.11ax (5G)", "802.11ac (5G)", "802.11ax,n,g-only (2G)"];
const APPS: Array<[string, string, string, number, string, string]> = [
  // app, category, service, port, protocol number, how much it moves
  ["HTTPS.BROWSER", "Web.Client", "HTTPS", 443, "6", "small"],
  ["QUIC", "Network.Service", "udp/443", 443, "17", "big"],
  ["SSH", "Network.Service", "SSH", 22, "6", "small"],
  ["WireGuard", "Proxy", "udp/51820", 51820, "17", "big"],
  ["OpenVPN", "Proxy", "udp/1194", 1194, "17", "small"],
  ["Video.Stream", "Video/Audio", "HTTPS", 443, "6", "huge"],
  ["NTP", "Network.Service", "NTP", 123, "17", "tiny"],
].map((a) => a as [string, string, string, number, string, string]);
const SITES: Array<[string, string]> = [
  ["www.example.org", "Information Technology"],
  ["schedule.example.org", "Information Technology"],
  ["mail.example", "Web-based Email"],
  ["news.example", "News and Media"],
  ["video.example", "Streaming Media and Download"],
  ["packages.example", "Information Technology"],
  ["maps.example", "Search Engines and Portals"],
  ["ntp.example", "Information Technology"],
];
const PLACES = ["United States", "United States", "Germany", "Canada", "Netherlands", "Japan"];
const outside = () => `${pick(["192.0.2", "198.51.100", "203.0.113"])}.${int(1, 254)}`;

type Line = { ts: number; text: string };
const lines: Line[] = [];
const KIT = `devname="${event.firewallName}" devid="FG000SAMPLE00000"`;
function log(ts: number, level: string, body: string) {
  const iso = new Date(ts).toISOString();
  lines.push({
    ts,
    text: `<${level === "warning" ? 132 : 133}>date=${iso.slice(0, 10)} time=${iso.slice(11, 19)} ${KIT} eventtime=${ts}000000 tz="+0000" ${body}`,
  });
}

const SSID = "patchbay";
const aps = Object.entries(event.accessPoints).map(([sn, a]) => ({ sn, ...a }));
const byRoom = (key: string) => aps.filter((a) => a.talkRoom === key);

type Session = { room: string; start: number; end: number; draw: number };
const raw = JSON.parse(readFileSync(join(ROOT, "event", "schedule.json"), "utf8"));
const sessions: Session[] = raw.schedule.conference.days.flatMap((d: any) =>
  Object.entries<any[]>(d.rooms).flatMap(([room, evs]) =>
    evs.map((e) => {
      const [h, m] = e.duration.split(":").map(Number);
      const start = Date.parse(e.date);
      return {
        room: event.talkRooms.find((r) => room.startsWith(r.match))!.key,
        start,
        end: start + (h * 60 + m) * MIN,
        draw: e.type === "Talk" || e.type === "Panel" ? 6 : 1,
      };
    }),
  ),
);

type Device = { mac: string; ip: string; name: string; band: string };
const devices: Device[] = Array.from({ length: DEVICES }, (_, i) => {
  const first = rnd() < 0.8 ? pick(["02", "06", "0a", "0e", "12", "a6"]) : "00";
  return {
    mac: [first, ...hex(5)].join(":"),
    ip: `10.20.${Math.floor(i / 200)}.${10 + (i % 200)}`,
    name:
      rnd() < 0.3 ? `${pick(OWNERS)}s-${pick(["laptop", "phone", "deck"])}` : pick(KINDS),
    band: pick(BANDS),
  };
});

let session = 1000;
function wireless(ts: number, d: Device, ap: (typeof aps)[number], action: string, desc: string) {
  log(ts, "notice", `logid="0104043573" type="event" subtype="wireless" level="notice" vd="root" logdesc="${desc}" sn="${ap.sn}" ap="${ap.name}" vap="${SSID}" ssid="${SSID}" stamac="${d.mac}" channel=${pick([1, 6, 11, 36, 44, 149])} radioband="${d.band}" signal=${-int(38, 78)} snr=${int(15, 50)} security="WPA3 SAE" encryption="AES" action="${action}" msg="${desc} ${d.mac}"`);
}
function traffic(ts: number, d: Device, ap: (typeof aps)[number]) {
  const [app, cat, service, port, proto, size] = pick(APPS);
  const dst = outside();
  const country = pick(PLACES);
  const rcvd = { tiny: 90, small: int(4_000, 900_000), big: int(1e6, 4e7), huge: int(5e7, 4e8) }[size]!;
  const deny = rnd() < 0.02;
  log(ts, "notice", `logid="0000000013" type="traffic" subtype="forward" level="notice" vd="root" srcip=${d.ip} srcname="${d.name}" srcport=${int(32768, 60999)} srcintf="${SSID}" srcintfrole="lan" srcssid="${SSID}" apsn="${ap.sn}" ap="${ap.name}" channel=36 radioband="${d.band}" dstip=${dst} dstport=${port} dstintf="wan1" dstintfrole="wan" srccountry="Reserved" dstcountry="${country}" sessionid=${session++} proto=${proto} action="${deny ? "deny" : "close"}" policyid=${deny ? 0 : 1} service="${service}" app="${app}" appcat="${cat}" duration=${int(1, 900)} sentbyte=${deny ? 0 : Math.round(rcvd / int(6, 30))} rcvdbyte=${deny ? 0 : rcvd} mastersrcmac="${d.mac}" srcmac="${d.mac}" srcserver=0`);
}
function dns(ts: number, d: Device) {
  const [q, cat] = pick(SITES);
  log(ts, "notice", `logid="1501054802" type="utm" subtype="dns" eventtype="dns-response" level="notice" vd="root" policyid=1 sessionid=${session++} srcip=${d.ip} srcport=${int(32768, 60999)} srcintf="${SSID}" dstip=192.0.2.53 dstport=53 dstintf="wan1" proto=17 profile="default" srcmac="${d.mac}" xid=${int(1, 65535)} qname="${q}" qtype="${pick(["A", "AAAA", "HTTPS"])}" qclass="IN" ipaddr="${outside()}" msg="Domain is monitored" action="pass" catdesc="${cat}"`);
}

const dayStarts = [0, 1].map((n) => Date.parse(event.startsAt) + n * 24 * 60 * MIN);
for (const start of dayStarts) {
  for (const d of devices) {
    if (rnd() < 0.2) continue; // not everyone comes both days
    let t = start + int(0, 180) * MIN;
    const leave = start + int(360, 560) * MIN;
    log(t, "information", `logid="0100026001" type="event" subtype="system" level="information" vd="root" logdesc="DHCP Ack log" interface="${SSID}" dhcp_msg="Ack" mac="${d.mac.toUpperCase()}" ip=${d.ip} lease=604800 hostname="${d.name}" msg="DHCP server sends a DHCPACK"`);
    while (t < leave) {
      // Go to something on the schedule, or stand in a hallway.
      const on = sessions.filter((s) => s.start <= t + 10 * MIN && s.end > t + 10 * MIN);
      const pool = on.flatMap((s) => Array(s.draw).fill(s) as Session[]);
      const s = pool.length && rnd() < 0.75 ? pick(pool) : null;
      const ap = s ? pick(byRoom(s.room)) : pick(aps.filter((a) => !a.talkRoom));
      const until = Math.min(leave, s ? Math.min(s.end, t + 100 * MIN) : t + int(5, 25) * MIN);
      wireless(t, d, ap, "client-authentication", "Wireless client authenticated");
      for (let u = t + int(1, 4) * MIN; u < until; u += int(3, 12) * MIN) {
        const at = u + int(0, 59) * 1000;
        const what = rnd();
        if (what < 0.35) wireless(at, d, ap, "client-ip-detected", "Wireless client IP assigned");
        else if (what < 0.7) traffic(at, d, ap);
        else dns(at, d);
      }
      t = Math.max(until, t + 5 * MIN) + int(0, 6) * MIN;
    }
  }
}

// The box itself, every five minutes, day and night.
const from = dayStarts[0] - 60 * MIN;
const to = Date.parse(event.endsAt) + 60 * MIN;
let tx = 0;
let rx = 0;
for (let t = from, n = 0; t < to; t += 5 * MIN, n++) {
  const hour = new Date(t).getUTCHours();
  const busy = hour >= 13 && hour < 22;
  tx += int(1e6, busy ? 4e8 : 5e6);
  rx += int(1e7, busy ? 5e9 : 5e7);
  log(t, "notice", `logid="0100040704" type="event" subtype="system" level="notice" vd="root" logdesc="System performance statistics" action="perf-stats" cpu=${busy ? int(4, 22) : int(0, 2)} mem=${int(31, 38)} totalsession=${busy ? int(900, 4200) : int(20, 80)} disk=0 bandwidth="${int(1, 900)}/${int(1, 900)}" setuprate=${int(1, 60)} sysuptime=${86_400 + n * 300} waninfo="name=${event.wanInterface},bytes=${tx}/${rx},packets=${Math.round(tx / 900)}/${Math.round(rx / 900)};" msg="Performance statistics"`);
  // The internet knocking.
  for (let k = int(0, 5); k > 0; k--) {
    const [service, port] = pick([["TELNET", 23], ["SSH", 22], ["RDP", 3389], ["HTTP", 80], ["tcp/8728", 8728]] as const);
    log(t + int(0, 299) * 1000, "notice", `logid="0001000014" type="traffic" subtype="local" level="notice" vd="root" srcip=${outside()} srcport=${int(1024, 65535)} srcintf="${event.wanInterface}" srcintfrole="wan" dstip=203.0.113.1 dstport=${port} dstintf="root" srccountry="${pick(PLACES)}" dstcountry="United States" sessionid=${session++} proto=6 action="deny" policyid=0 service="${service}" sentbyte=0 rcvdbyte=0`);
  }
  if (rnd() < 0.4) {
    const n = int(1, 12);
    log(t + int(0, 299) * 1000, "warning", `logid="0104043563" type="event" subtype="wireless" level="warning" vd="root" logdesc="Rogue AP detected" ssid="${pick(["Hotel Guest", "Lobby Printer", "Room 1201", "definitely not a rogue"])}" bssid="00:00:5e:00:53:${n.toString(16).padStart(2, "0")}" aptype=0 rate=130 radioband="11AXGHE20" channel=${pick([1, 6, 11])} action="rogue-ap-detected" manuf="Sample Radio Co." security="WPA2" encryption="AES" signal=${-int(50, 85)} noise=-95 live=${int(10, 9000)} age=0 onwire="no" detectionmethod="N/A" stamac="N/A" apscan="N/A" sndetected="${pick(aps).sn}" radioiddetected=1 msg="AP nearby"`);
  }
}

// Lines the sample hunt asks about. See event/challenges.ts.
const dayOne = dayStarts[0];
log(dayOne + 317 * MIN + 7_000, "warning", `logid="0100032002" type="event" subtype="system" level="alert" vd="root" logdesc="Admin login failed" sn="0" user="toaster" ui="ssh(10.20.0.99)" method="ssh" srcip=10.20.0.99 dstip=10.20.0.1 action="login" status="failed" reason="name_invalid" msg="Administrator toaster login failed from ssh(10.20.0.99) because of invalid user name"`);
log(dayOne + 1711 * MIN + 41_000, "warning", `logid="0720018432" type="utm" subtype="anomaly" eventtype="anomaly" level="alert" vd="root" severity="critical" srcip=198.51.100.23 srccountry="Netherlands" dstip=203.0.113.1 srcintf="${event.wanInterface}" sessionid=0 action="clear_session" proto=6 service="tcp/31337" count=4096 attack="tcp_syn_flood" srcport=31337 dstport=31337 attackid=100663396 policyid=1 crlevel="critical" msg="anomaly: tcp_syn_flood, 4097 > threshold 2000, repeats 4096 times"`);
log(dayOne + 402 * MIN + 12_000, "notice", `logid="1501054802" type="utm" subtype="dns" eventtype="dns-response" level="notice" vd="root" policyid=1 sessionid=${session++} srcip=10.20.0.42 srcport=40404 srcintf="${SSID}" dstip=192.0.2.53 dstport=53 dstintf="wan1" proto=17 profile="default" xid=1337 qname="who-unplugged-it.example" qtype="TXT" qclass="IN" msg="Domain is monitored" action="pass" catdesc="Unrated"`);

lines.sort((a, b) => a.ts - b.ts);
const days = new Map<string, string[]>();
for (const l of lines) {
  const day = new Date(l.ts).toISOString().slice(0, 10);
  const list = days.get(day) ?? [];
  list.push(event.privacy.maskDevices ? maskLine(l.text, SAMPLE_KEY) : l.text);
  days.set(day, list);
}
mkdirSync(LOG_DIR, { recursive: true });
for (const [day, list] of [...days].sort()) {
  const file = join(LOG_DIR, `fortios-${day}.log.gz`);
  writeFileSync(file, gzipSync(list.join("\n") + "\n"));
  console.log(`[sample] ${file}: ${list.length} lines`);
}
