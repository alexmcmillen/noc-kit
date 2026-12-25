/**
 * Copies the daily log files from a running noc-kit site, live or archive:
 *
 *   bun run fetch-logs https://noc.example.org
 */
import { createWriteStream, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { LOG_DIR, LOG_NAME } from "../lib/paths";

const site = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https?:\/\//.test(site)) {
  console.error("usage: bun run fetch-logs https://noc.example.org");
  process.exit(1);
}
const res = await fetch(`${site}/api/logs`);
if (!res.ok) throw new Error(`${site}/api/logs answered ${res.status}`);
const { files } = (await res.json()) as { files: Array<{ name: string; bytes: number }> };
mkdirSync(LOG_DIR, { recursive: true });
for (const f of files) {
  if (!LOG_NAME.test(f.name)) throw new Error(`unexpected file name from ${site}`);
  const path = join(LOG_DIR, f.name);
  if (Bun.file(path).size === f.bytes) continue;
  const log = await fetch(`${site}/api/logs/${f.name}`, { decompress: false } as RequestInit);
  if (!log.ok || !log.body) throw new Error(`${f.name}: ${log.status}`);
  await pipeline(Readable.fromWeb(log.body as never), createWriteStream(`${path}.part`));
  const got = Bun.file(`${path}.part`).size;
  if (got !== f.bytes) throw new Error(`${f.name}: got ${got} of ${f.bytes} bytes`);
  renameSync(`${path}.part`, path);
  console.log(`[fetch] ${f.name}: ${f.bytes} bytes`);
}
