/**
 * Looks for things that shouldn't be in a public repo, in every file git knows
 * about: keys, serial numbers, hardware addresses, and addresses that are
 * neither private nor reserved for documentation.
 *
 *   bun run leak-check                  the built-in checks
 *   bun run leak-check words.txt        also every line of words.txt, any case
 *
 * Keep words.txt out of the repo. Room names, volunteers' names and device
 * names from your own logs belong in it.
 */
import { readFileSync } from "node:fs";
import { ROOT } from "../lib/paths";

const okIp = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|22[4-9]\.|23\d\.|25[0-5]\.)/;
const okMac = /^(00.00.5e.00.53|(00.){5}|(ff.){5}|00.11.22.33.44|a6.11.22.33.44|aa.bb.cc.dd.ee|3c.22.fb.00.00|02.00.00.00.00)/i;
const CHECKS: Array<[string, RegExp, RegExp?]> = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["token", /\b(gh[pousr]_\w{20,}|github_pat_\w{20,}|glpat-[\w-]{20,}|AIza[\w-]{30,}|zo_sk_[\w-]{10,}|sk-[\w-]{20,}|xox[abp]-[\w-]{10,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{10,}\.eyJ[\w-]{10,})\b/g],
  ["stored password", /\bENC [A-Za-z0-9+/=]{16,}/g],
  ["filled-in setting", /\b\w*(?:SECRET|MASK_KEY|TOKEN|PASSWORD|API_KEY)\w*\s*[=:]\s*["']?[\w+/-]{16,}/g, /0123456789abcdef/],
  ["Fortinet serial number", /\b(?:F[0-9A-Z]|S\d)(?=[A-Z]*\d)[0-9A-Z]{14}\b/g, /SAMPLE/],
  ["hardware address", /\b[0-9a-f]{2}(?:([:-])[0-9a-f]{2})(?:\1[0-9a-f]{2}){4}\b/gi, okMac],
  ["public address", /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, okIp],
  ["email address", /\b[\w.+-]+@[\w-]+\.[a-z]{2,}\b/gi, /@(example\.|[\w-]+\.example$)/i],
];
const wordsFile = process.argv[2];
const words = wordsFile
  ? readFileSync(wordsFile, "utf8").split("\n").map((w) => w.trim().toLowerCase()).filter((w) => w.length > 2)
  : [];

const git = Bun.spawnSync(["git", "ls-files", "-co", "--exclude-standard"], { cwd: ROOT });
const files = git.stdout.toString().split("\n").filter((f) => f && !/^bun\.lock$|\.(png|jpg|webp|woff2)$/.test(f));
if (!git.success || !files.length) {
  console.error("git lists no files here, so nothing was checked");
  process.exit(1);
}
let found = 0;
const seen = new Set<string>();
function report(file: string, line: number, what: string, value: string) {
  const key = `${file}|${what}|${value.toLowerCase()}`;
  if (seen.has(key)) return;
  seen.add(key);
  found++;
  console.log(`${file}:${line}: ${what}: ${value}`);
}
const boundary = (s: string, at: number, len: number) =>
  !/\w/.test(s[at - 1] ?? "") && !/\w/.test(s[at + len] ?? "");

for (const file of files) {
  // Can't be read as text. Open it in Wireshark: names and addresses are in there.
  if (/\.pcap(ng)?$/.test(file)) {
    report(file, 1, "packet capture, look inside it", file);
    continue;
  }
  const text = readFileSync(`${ROOT}/${file}`, "utf8");
  for (const [i, line] of text.split("\n").entries()) {
    for (const [what, re, ok] of CHECKS)
      for (const m of line.matchAll(re)) if (!ok?.test(m[0])) report(file, i + 1, what, m[0]);
    const lower = line.toLowerCase();
    for (const w of words) {
      const at = lower.indexOf(w);
      if (at !== -1 && boundary(lower, at, w.length)) report(file, i + 1, "listed word", w);
    }
  }
}
console.log(found ? `${found} to look at in ${files.length} files` : `nothing found in ${files.length} files`);
process.exit(found ? 1 : 0);
