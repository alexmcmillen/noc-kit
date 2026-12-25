/** FortiOS key=value syslog, the one place that knows the format. */
const KV_RE = /(\w+)=("([^"]*)"|\S+)/g;

export function parseKv(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of line.matchAll(KV_RE)) {
    out[m[1]] = m[3] !== undefined ? m[3] : m[2];
  }
  return out;
}

/** Locally administered bit: second nibble of the first octet is 2, 6, a, e. */
export function isRandomizedMac(mac: string): boolean {
  return "26ae".includes(mac.toLowerCase()[1]);
}

/**
 * Hostnames a device volunteers by default rather than a name its owner chose.
 * Dozens of unrelated people show up as "Watch" or "MacBookPro".
 */
const DEFAULT_NAMES = [
  /^(iphone|ipad|ipod|watch|apple-?watch|mac|imac|macbook(-?(air|pro))?)$/i,
  /^(android|galaxy)[-_ ]?[a-z0-9+ -]*$/i,
  /^pixel[-_ ]?[0-9][a-z0-9 -]*$/i,
  /^(oneplus|sm|redmi|moto|xperia|vivo|oppo)[-_ ]?[a-z0-9 -]*$/i,
  /^(desktop|laptop|win|pc)[-_][a-z0-9]+$/i,
  /^(windows|desktop|laptop|pc|ubuntu|debian|fedora|archlinux|kali|n\/a)$/i,
  /^(fortiap|fortigate|fp[0-9]{3}[a-z0-9]*|fgt[0-9a-z]*)/i,
  /^(espressif|esp[-_][0-9a-f]+|raspberrypi|localhost|unknown|chromecast|google[-_ ](home|nest)[a-z0-9 -]*|amazon[-_ ][a-z0-9 -]*|echo[-_ ][a-z0-9 -]*|roku[a-z0-9 -]*|firetv[a-z0-9 -]*)$/i,
];
export function isDefaultName(name: string): boolean {
  const n = name.trim();
  return !n || DEFAULT_NAMES.some((re) => re.test(n));
}
