/**
 * Replaces device names and hardware addresses with made-up ones, one log line
 * at a time, before the line is stored. The same device always gets the same
 * made-up name and address, so searches, trails and counts still work.
 *
 * What stays: inside IP addresses (they mean nothing outside the building),
 * names a device ships with ("iPhone"), and whether an address was randomized.
 * What this does not do: hide where a device was or what it looked up. Someone
 * who knows where a person sat at a given minute can still find that trail.
 */
import { createHmac } from "node:crypto";
import { isDefaultName } from "../lib/fortios";

const MAC = "[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}";
const FIELD_MACS = new RegExp(
  `\\b(mac|stamac|srcmac|dstmac|mastersrcmac|masterdstmac)="?(${MAC})"?`,
  "g",
);
const ANY_MAC = new RegExp(`\\b${MAC}\\b`, "g");
const NAME_FIELDS = /\b(srcname|dstname)="([^"]*)"/g;
const DHCP_NAME = /\bhostname="([^"]*)"/;

const ADJ = "amber brisk calm clever copper cosmic crisp dapper dusty eager fuzzy gentle golden hollow humble icy jolly keen lively lucky mellow misty nimble noble odd plucky proud quiet rapid rusty sharp silent sleepy snappy solar spry stormy sunny swift tidy velvet vivid wild witty zesty".split(" ");
const NOUN = "acorn anvil badger beacon bobbin cactus comet cricket dynamo ember falcon ferret gadget gecko harbor heron inkwell jackal kettle lantern lemur magnet marmot meteor nebula newt orbit otter pebble pelican piston quail radish raven saffron socket sparrow teapot thimble toucan tundra turnip vortex walnut willow wombat yonder zephyr".split(" ");

function digest(key: string, kind: string, value: string): Buffer {
  return createHmac("sha256", key).update(`${kind}|${value}`).digest();
}

export function maskMac(mac: string, key: string): string {
  const plain = mac.toLowerCase();
  if (/^(ff:){5}ff$|^(00:){5}00$|^01:|^33:33/.test(plain)) return mac;
  const d = digest(key, "mac", plain);
  const randomized = (parseInt(plain.slice(0, 2), 16) & 2) !== 0;
  const bytes = [...d.subarray(0, 6)];
  // Unicast, and randomized only if the real one was.
  bytes[0] = (bytes[0] & 0xfc) | (randomized ? 2 : 0);
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join(":");
}

export function maskName(name: string, key: string): string {
  if (isDefaultName(name)) return name;
  const d = digest(key, "name", name.trim().toLowerCase());
  return `${ADJ[d[0] % ADJ.length]}-${NOUN[d[1] % NOUN.length]}-${d.readUInt16BE(2) % 1000}`;
}

export function maskLine(line: string, key: string): string {
  // Names first: a chosen name can repeat in msg="...", so replace it there too.
  const names = new Set<string>();
  for (const m of line.matchAll(NAME_FIELDS)) names.add(m[2]);
  if (/\bdhcp_msg="/.test(line)) {
    const h = DHCP_NAME.exec(line)?.[1];
    if (h) names.add(h);
  }
  let out = line;
  for (const n of names) {
    const masked = maskName(n, key);
    if (masked !== n) out = out.replaceAll(n, masked);
  }
  // A neighbour's access point (bssid=) is not an attendee, so it is left
  // alone, unless the line also names a device with that address.
  const devices = new Set<string>();
  for (const m of out.matchAll(FIELD_MACS)) devices.add(m[2].toLowerCase());
  if (devices.size === 0) return out;
  return out.replace(ANY_MAC, (m) =>
    devices.has(m.toLowerCase()) ? maskMac(m, key) : m,
  );
}
