/**
 * Turns the finished conference into files that need no server:
 *
 *   bun run archive
 *
 * Reads the daily logs (data/logs, or NOC_LOGS) and event/, builds the pages in
 * archive mode, and writes everything to dist-archive/. Run it on the NOC box, or
 * anywhere after `bun run fetch-logs https://noc.example.org`.
 */
import { createReadStream, cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGunzip, gzipSync } from "node:zlib";
import { event } from "../event/config";
import type { Block, BlockDay, BlockManifest } from "../hunt/blocks";
import { listDays } from "../hunt/files";
import { LOG_DIR, ROOT } from "../lib/paths";
import { shapeDevice, shapeMerged, trackIndex, type Movements, type ScheduleStats } from "../server/track";

/** Uncompressed. Small enough to fetch on a phone, large enough to compress well. */
const BLOCK_BYTES = 8 * 1024 * 1024;
/** Limits of Cloudflare's free plan. */
const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Not dist/: that is the live site's, and this holds files only the Worker may read. */
const DIST = join(ROOT, "dist-archive");
const DATA = join(DIST, "_data");
const WORK = join(ROOT, ".archive");
const NOINDEX = process.env.NOINDEX === "1";

async function run(cmd: string[], env: Record<string, string> = {}) {
  console.log(`[archive] ${cmd.join(" ")}`);
  const p = Bun.spawn(cmd, {
    cwd: ROOT,
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, NOC_DATA: WORK, NOC_LOGS: LOG_DIR, ...env },
  });
  if ((await p.exited) !== 0) throw new Error(`${cmd[0]} ${cmd[1]} failed`);
}
const put = (path: string, value: unknown) => writeFileSync(join(DATA, path), JSON.stringify(value));

/** Cuts one day at line ends and compresses each piece by itself. */
export async function* blocksOf(
  chunks: AsyncIterable<Uint8Array>,
  size = BLOCK_BYTES,
): AsyncGenerator<{ start: number; end: number; data: Uint8Array }> {
  let parts: Buffer[] = [];
  let held = 0;
  let start = 0;
  for await (const chunk of chunks) {
    parts.push(Buffer.from(chunk));
    held += chunk.length;
    while (held >= size) {
      const all = Buffer.concat(parts);
      const cut = all.lastIndexOf(10, size - 1) + 1 || all.indexOf(10) + 1;
      if (!cut) {
        parts = [all];
        break; // one enormous line, wait for its end
      }
      yield { start, end: start + cut, data: all.subarray(0, cut) };
      start += cut;
      parts = [all.subarray(cut)];
      held -= cut;
    }
  }
  if (held) yield { start, end: start + held, data: Buffer.concat(parts) };
}

async function main() {
  const days = listDays(LOG_DIR);
  if (days.length === 0) throw new Error(`no log files in ${LOG_DIR}`);
  if (!event.privacy.publishLogs) throw new Error("privacy.publishLogs is off, and an archive is the logs");
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });

  // The pages first: this empties the folder.
  await run(["bun", "run", "vite", "build", "--outDir", "dist-archive"], { VITE_NOC_ARCHIVE: "1", NODE_ENV: "production" });
  for (const d of ["track/device", "track/ip", "pcaps"]) mkdirSync(join(DATA, d), { recursive: true });

  // The numbers. event/final/telemetry.json, when it is there, wins: it is
  // what the site already said on the day it closed.
  const kept = join(ROOT, "event", "final", "telemetry.json");
  if (existsSync(kept)) cpSync(kept, join(DATA, "telemetry.json"));
  else {
    await run(["bun", "analyzer/analyze.ts", "--final"]);
    cpSync(join(WORK, "telemetry.json"), join(DATA, "telemetry.json"));
  }
  if (!existsSync(join(WORK, "dhcp-names.json")))
    await run(["bun", "analyzer/analyze.ts", "--final"], { NOC_OFFLINE: "1" });
  await run(["bun", "analyzer/schedule-stats.ts", "--final"]);
  cpSync(join(WORK, "schedule-stats.json"), join(DATA, "schedule-stats.json"));
  cpSync(join(ROOT, "event", "findings.json"), join(DATA, "shame.json"));
  const usage = join(ROOT, "event", "usage.json");
  if (existsSync(usage)) cpSync(usage, join(DATA, "usage.json"));
  for (const p of event.pcaps) cpSync(join(ROOT, "event", "pcaps", p.name), join(DATA, "pcaps", p.name));

  // The tracker, one file per device. The Worker reads them, nobody else can.
  let devices = 0;
  if (event.privacy.tracker) {
    await run(["bun", "analyzer/movements.ts"]);
    const idx: Movements = await Bun.file(join(WORK, "movements.json")).json();
    const sched: ScheduleStats = await Bun.file(join(WORK, "schedule-stats.json")).json();
    put("track/index.json", trackIndex(idx));
    for (const [mac, d] of Object.entries(idx.devices)) {
      put(`track/device/${mac.replaceAll(":", "")}.json`, shapeDevice(d, idx, sched));
      devices++;
    }
    for (const ip of Object.keys(idx.identities ?? {})) {
      const merged = shapeMerged(ip, idx, sched);
      if (merged) put(`track/ip/${ip}.json`, merged);
    }
  }

  // The logs, cut into blocks the hunt page can search.
  const manifest: BlockManifest = { version: 1, days: [] };
  for (const day of days) {
    const dir = join(DIST, "_blocks", day.stem);
    mkdirSync(dir, { recursive: true });
    const file = createReadStream(join(LOG_DIR, day.name), { highWaterMark: 1 << 20 });
    const blocks: Block[] = [];
    for await (const b of blocksOf(day.gz ? file.pipe(createGunzip()) : file)) {
      const gz = gzipSync(b.data, { level: 6 });
      const hash = new Bun.CryptoHasher("sha256").update(gz).digest("hex").slice(0, 12);
      const name = `${day.stem}/${String(blocks.length).padStart(3, "0")}-${hash}.bin`;
      writeFileSync(join(DIST, "_blocks", name), gz);
      blocks.push({ file: name, start: b.start, end: b.end, bytes: gz.length });
    }
    const rawBytes = blocks.at(-1)?.end ?? 0;
    manifest.days.push({ ...day, rawBytes, blocks } satisfies BlockDay);
    console.log(`[archive] ${day.name}: ${blocks.length} blocks`);
  }
  writeFileSync(join(DIST, "_blocks", "manifest.json"), JSON.stringify(manifest));
  put("days.json", days);

  const { SECURITY_HEADERS } = await import("../server/api");
  const all = Object.entries(SECURITY_HEADERS).map(([k, v]) => `  ${k}: ${v}`);
  if (NOINDEX) all.push("  X-Robots-Tag: noindex, nofollow");
  writeFileSync(
    join(DIST, "_headers"),
    `/*\n${all.join("\n")}\n\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/_blocks/fortios-*\n  Cache-Control: public, max-age=31536000, immutable\n`,
  );

  const files = readdirSync(DIST, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  const big = files.filter((f) => Bun.file(join(f.parentPath, f.name)).size > MAX_FILE_BYTES);
  if (files.length > MAX_FILES || big.length)
    throw new Error(`too much for the free plan: ${files.length} files, ${big.length} over 25 MiB`);
  console.log(`[archive] done: ${files.length} files, ${devices} devices, ${manifest.days.length} days`);
}

if (import.meta.main) await main();
