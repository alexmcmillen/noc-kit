/**
 * Replaces what names a person or a device with something made up, one log line
 * at a time, before the line is stored. The same device always gets the same
 * made-up name and address, so searches, trails and counts still work.
 *
 * Masked: device names, user names, e-mail addresses, hardware addresses in
 * every spelling (inside IPv6 addresses too), other people's wireless networks,
 * the firewall's serial number, and whatever follows a "?" in a web address.
 *
 * What stays: inside IP addresses (they mean nothing outside the building), a
 * short list of names a device ships with ("iPhone"), and whether a hardware
 * address was randomized.
 *
 * What this does not do: hide where a device was or what it looked up. Someone
 * who knows where a person sat at a given minute can still find that trail.
 */
import { createHmac } from "node:crypto";

/**
 * Exact names only. "Galaxy S24 Alice Smith" also starts like a name from the
 * factory, so nothing here may allow free text.
 */
const SHIPPED_NAMES = [
  /^(n\/a|unknown|localhost|iphone|ipad|ipod|watch|apple-?watch|mac|imac|macbook(-?(air|pro))?)$/i,
  /^(android|windows|desktop|laptop|pc|ubuntu|debian|fedora|archlinux|kali|raspberrypi|espressif|chromecast)$/i,
  /^pixel-\d{1,2}(a|-pro|-pro-xl|-fold)?$/i,
  /^galaxy-[as]\d{1,2}(-(ultra|plus|fe))?$/i,
];
/** Fields that hold a device's name. hostname= is one only in a DHCP line; elsewhere it is a website. */
const NAME_FIELDS = new Set(["srcname", "dstname", "srchostname", "dsthostname"]);
/** Fields that hold a person's login or address. */
const USER_FIELDS = new Set(["user", "unauthuser", "srcuser", "dstuser", "xauthuser", "clouduser", "login", "from", "to", "sender", "recipient", "cc"]);
/** Sentences and web addresses, where a name from another field can turn up again. */
const TEXT_FIELDS = new Set(["msg", "qname", "url", "referralurl", "hostname", "filename", "agent", "desc"]);
const DHCP_LINE = /\bdhcp_msg="|\blogdesc="DHCP/i;
const ROGUE_LINE = /\baction="rogue-ap|\blogdesc="[^"]*\brogue\b/i;

/** key="value" or key=value. A quoted value ends at the quote before the next key. */
const FIELD = /([\w-]+)=(?:"(.*?)"(?=\s+[\w-]+=|\s*$)|"([^"]*)"?|([^\s"]*))/g;
const MAC = /(?<![\w:.-])(?:[0-9a-f]{2}(?::[0-9a-f]{2}){5}|[0-9a-f]{2}(?:-[0-9a-f]{2}){5}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})(?![\w:-]|\.\w)/gi;
const BARE_MAC = /(\b\w*mac\w*="?)([0-9a-f]{12})(?![0-9a-z])/gi;
/** The end of an IPv6 address that was made from a hardware address. */
const EUI64 = /\b([0-9a-f]{1,4}):([0-9a-f]{0,2})ff:fe([0-9a-f]{2}):([0-9a-f]{1,4})(?![0-9a-f:])/gi;
const EMAIL = /[\w.+%-]+@((?:[\w-]+\.)+[a-z]{2,})\b/gi;
/** Lookups that never leave the building usually carry a device's own name. */
const LOCAL_NAME = /^([^.]+)((?:\.[^.]+)*?\.(?:local|lan|home|internal|localdomain|intranet|corp|home\.arpa))?\.?$/i;
const LOCAL_WORDS = /^(_.*|wpad|isatap|localhost|router|gateway|lb|b|db|dr|r)$/i;

const ADJ = "amber brisk calm clever copper cosmic crisp dapper dusty eager fuzzy gentle golden hollow humble icy jolly keen lively lucky mellow misty nimble noble odd plucky proud quiet rapid rusty sharp silent sleepy snappy solar spry stormy sunny swift tidy velvet vivid wild witty zesty".split(" ");
const NOUN = "acorn anvil badger beacon bobbin cactus comet cricket dynamo ember falcon ferret gadget gecko harbor heron inkwell jackal kettle lantern lemur magnet marmot meteor nebula newt orbit otter pebble pelican piston quail radish raven saffron socket sparrow teapot thimble toucan tundra turnip vortex walnut willow wombat yonder zephyr".split(" ");

function digest(key: string, kind: string, value: string): Buffer {
  return createHmac("sha256", key).update(`${kind}|${value}`).digest();
}

function maskBytes(hex: string, key: string): string {
  const first = parseInt(hex.slice(0, 2), 16);
  if (first & 1 || /^0+$/.test(hex)) return hex; // everyone, a group, or nobody
  const plain = hex.toLowerCase().replace(/../g, "$&:").slice(0, -1);
  const bytes = [...digest(key, "mac", plain).subarray(0, 6)];
  // Unicast, and randomized only if the real one was.
  bytes[0] = (bytes[0] & 0xfc) | (first & 2);
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Keeps the spelling: colons, dashes or dots. */
export function maskMac(mac: string, key: string): string {
  const plain = mac.replace(/[^0-9a-f]/gi, "");
  const masked = maskBytes(plain, key);
  if (masked === plain) return mac;
  let i = 0;
  return mac.replace(/[0-9a-f]/gi, () => masked[i++]);
}

function madeUp(kind: string, value: string, key: string): string {
  const d = digest(key, kind, value.trim().toLowerCase());
  return `${ADJ[d[0] % ADJ.length]}-${NOUN[d[1] % NOUN.length]}-${d.readUInt16BE(2) % 1000}`;
}

export function maskName(name: string, key: string): string {
  const n = name.trim();
  return !n || SHIPPED_NAMES.some((re) => re.test(n)) ? name : madeUp("name", n, key);
}
const maskUser = (user: string, key: string) => (!user.trim() || /^n\/a$/i.test(user) ? user : madeUp("user", user, key));

function maskLookup(qname: string, key: string): string {
  const m = LOCAL_NAME.exec(qname);
  if (!m || LOCAL_WORDS.test(m[1])) return qname;
  return maskName(m[1], key) + qname.slice(m[1].length);
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `ownNetworks` are the conference's network names, which stay readable. */
export function maskLine(line: string, key: string, ownNetworks: readonly string[] = []): string {
  // Addresses first, over the whole line, so nothing else can cut one in half.
  const plain = line
    .replace(MAC, (m) => maskMac(m, key))
    .replace(BARE_MAC, (_, before, m) => before + maskBytes(m, key))
    .replace(EUI64, (_, a: string, b: string, c: string, d: string) => {
      const hex = a.padStart(4, "0") + b.padStart(2, "0") + c + d.padStart(4, "0");
      const flip = (h: string) => (parseInt(h.slice(0, 2), 16) ^ 2).toString(16).padStart(2, "0") + h.slice(2);
      const x = flip(maskBytes(flip(hex), key));
      return `${x.slice(0, 4)}:${x.slice(4, 6)}ff:fe${x.slice(6, 8)}:${x.slice(8)}`;
    });
  const dhcp = DHCP_LINE.test(plain);
  const rogue = ROGUE_LINE.test(plain);

  const swap = (field: string, value: string): string | null => {
    if (NAME_FIELDS.has(field) || (dhcp && field === "hostname")) return maskName(value, key);
    if (USER_FIELDS.has(field)) return maskUser(value, key);
    if (rogue && field === "ssid" && value && value !== "N/A" && !ownNetworks.includes(value)) return madeUp("ssid", value, key);
    if (field === "devid") return "FIREWALL";
    return null;
  };
  const again: Array<[RegExp, string]> = [];
  for (const m of plain.matchAll(FIELD)) {
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    const masked = swap(m[1].toLowerCase(), value);
    if (masked !== null && masked !== value && value.trim())
      again.push([new RegExp(`(?<![\\w-])${literal(value.trim())}(?![\\w-])`, "gi"), masked]);
  }
  const fields = (text: string): string =>
    text.replace(FIELD, (whole: string, name: string, q?: string, open?: string, bare?: string) => {
      const field = name.toLowerCase();
      const value = q ?? open ?? bare ?? "";
      let out = swap(field, value);
      if (out === null) {
        // A value can hold what looks like more fields, when someone put quotes in it.
        out = field === "qname" ? maskLookup(value, key) : value.includes('="') ? fields(value) : value;
        if (TEXT_FIELDS.has(field)) {
          for (const [re, masked] of again) out = out.replace(re, () => masked);
          out = out.replace(/\/\/[^/@\s"]*@/g, "//").replace(/\?[^\s"]+/g, "?...");
        }
      }
      if (out === value) return whole;
      if (bare !== undefined) return `${name}=${out}`;
      return `${name}="${out}${q !== undefined || whole.endsWith('"') ? '"' : ""}`;
    });
  return fields(plain).replace(EMAIL, (m, domain: string) => `${maskUser(m, key)}@${domain}`);
}
