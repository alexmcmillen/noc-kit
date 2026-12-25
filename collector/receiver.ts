/**
 * FortiOS syslog receiver. Runs on a box on the NOC network, next to the
 * firewall. Never expose this port to the internet.
 *
 * Accepts RFC 6587 framing over TCP in both flavors:
 *   - octet-counted:      "123 <134>date=2030-05-17 ..."
 *   - non-transparent:    "<134>date=2030-05-17 ...\n"
 *
 * Valid syslog lines are appended to logs/fortios-YYYY-MM-DD.log (UTC).
 * Anything that does not start with a syslog <PRI> header is dropped and
 * counted as junk; connections that send sustained garbage are closed.
 *
 * Every 2 minutes (and once at startup) it spawns analyze.ts, which distills
 * the raw logs into telemetry.json for the dashboard. Log files older than yesterday are gzipped
 * in place (the live analyzer only reads today and yesterday).
 *
 * With privacy.maskDevices on, names and hardware addresses are replaced before
 * a line is written, so no unmasked copy is ever stored. With
 * privacy.adminEvents off, the firewall's own logins and changes are not stored.
 */

import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  type WriteStream,
} from "node:fs";
import { join } from "node:path";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { event } from "../event/config";
import { isAdminEvent, oneLine } from "../lib/fortios";
import { LOG_DIR, ROOT } from "../lib/paths";
import { maskLine } from "./mask";

const PORT = Number(process.env.SYSLOG_PORT ?? 5140);
/** Interface to listen on. Set it to the box's NOC address, not 0.0.0.0. */
const HOST = process.env.SYSLOG_HOST ?? "127.0.0.1";
/** Comma separated addresses allowed to send. Needed unless HOST is this machine itself. */
const SENDERS = (process.env.SYSLOG_SENDERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (!SENDERS.length && !/^(127\.|::1$|localhost$)/.test(HOST)) {
  console.error("[syslog] Set SYSLOG_SENDERS to the firewall's address. Otherwise anyone who reaches this port can write to your public logs.");
  process.exit(1);
}
const MAX_CONNECTIONS = 32;
/** Stops storing for the day after this much, so a flood can't fill the disk. */
const MAX_DAY_BYTES = Number(process.env.LOG_MAX_DAY_GB || 20) * 1e9;
const MAX_LINE = 8 * 1024;
const MAX_BUFFER = 64 * 1024;
/** 0 keeps every day. Logs are the archive, so nothing is deleted by default. */
const RETENTION_DAYS = Number(process.env.LOG_RETENTION_DAYS ?? 0);
const ANALYZE_INTERVAL_MS = 2 * 60 * 1000;
const SCHEDULE_INTERVAL_MS = 10 * 60 * 1000;

mkdirSync(LOG_DIR, { recursive: true });

/**
 * The key behind the made-up names. It has to stay the same for the whole
 * conference, and has to be thrown away after it. See docs/privacy.md.
 */
const MASK_KEY = process.env.MASK_KEY ?? "";
if (event.privacy.maskDevices && MASK_KEY.length < 32) {
  console.error(
    "[syslog] privacy.maskDevices is on, so MASK_KEY has to be set to 32 or more characters.",
  );
  process.exit(1);
}

const stats = { accepted: 0, rejected: 0, withheld: 0, connections: 0 };
let open = 0;

const SYSLOG_RE = /^<\d{1,3}>/;

function utcDateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function logFilePath(): string {
  return join(LOG_DIR, `fortios-${utcDateStamp()}.log`);
}

let stream: WriteStream | null = null;
let streamPath = "";
let dayBytes = 0;

function appendLine(line: string) {
  const path = logFilePath();
  if (!stream || streamPath !== path) {
    stream?.end();
    stream = createWriteStream(path, { flags: "a" });
    // A full disk must not stop the collector. The next line opens a new stream.
    stream.on("error", (err) => {
      console.error("[syslog] cannot write:", err.message);
      stream = null;
    });
    streamPath = path;
    dayBytes = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  }
  if (dayBytes > MAX_DAY_BYTES) {
    stats.rejected++;
    return;
  }
  dayBytes += Buffer.byteLength(line) + 1;
  stream.write(line + "\n");
}

function handleLine(raw: string) {
  const line = oneLine(Buffer.from(raw, "latin1").toString("utf8"));
  if (!line) return;
  if (line.length > MAX_LINE || !SYSLOG_RE.test(line)) {
    stats.rejected++;
    return;
  }
  if (!event.privacy.adminEvents && isAdminEvent(line)) {
    stats.withheld++;
    return;
  }
  stats.accepted++;
  appendLine(event.privacy.maskDevices ? maskLine(line, MASK_KEY, event.networks) : line);
}

/**
 * Consume complete frames from a connection buffer. Returns the unconsumed
 * remainder. Supports octet-counted and newline-delimited framing mixed on
 * the same connection (FortiOS uses newline-delimited by default; some
 * relays re-frame with octet counts).
 */
function drainBuffer(buf: string): string {
  let rest = buf;
  for (;;) {
    const octet = rest.match(/^(\d{1,5}) /);
    if (octet) {
      const len = Number(octet[1]);
      const start = octet[0].length;
      if (len > MAX_LINE) {
        stats.rejected++;
        rest = rest.slice(start);
        continue;
      }
      if (rest.length < start + len) return rest;
      handleLine(rest.slice(start, start + len));
      rest = rest.slice(start + len);
      continue;
    }
    const nl = rest.indexOf("\n");
    if (nl === -1) return rest;
    handleLine(rest.slice(0, nl));
    rest = rest.slice(nl + 1);
  }
}

type ConnData = { buf: string; junk: number } | undefined;

Bun.listen<ConnData>({
  hostname: HOST,
  port: PORT,
  socket: {
    open(socket) {
      if (open >= MAX_CONNECTIONS || (SENDERS.length && !SENDERS.includes(socket.remoteAddress.replace(/^::ffff:/, "")))) {
        stats.rejected++;
        socket.end();
        return;
      }
      open++;
      stats.connections++;
      socket.data = { buf: "", junk: 0 };
    },
    data(socket, chunk) {
      if (!socket.data) return;
      const before = stats.rejected;
      // One character per byte: frame lengths count bytes, and a character can
      // arrive in two halves. handleLine turns the finished line into text.
      socket.data.buf += chunk.toString("latin1");
      if (socket.data.buf.length > MAX_BUFFER) {
        stats.rejected++;
        socket.end();
        return;
      }
      socket.data.buf = drainBuffer(socket.data.buf);
      socket.data.junk += stats.rejected - before;
      if (socket.data.junk > 50) socket.end();
    },
    close(socket) {
      if (!socket.data) return;
      open--;
      if (socket.data.buf) drainBuffer(socket.data.buf + "\n");
    },
    error() {},
  },
});

function pruneOldLogs() {
  if (!RETENTION_DAYS) return;
  const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  for (const name of readdirSync(LOG_DIR)) {
    const m = name.match(/^fortios-(\d{4}-\d{2}-\d{2})\.log(\.gz)?$/);
    if (m && new Date(`${m[1]}T00:00:00Z`).getTime() < cutoff) {
      try {
        unlinkSync(join(LOG_DIR, name));
      } catch {}
    }
  }
}

/** Gzip finished daily logs (older than yesterday UTC) to save disk. */
async function compressOldLogs() {
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  for (const name of readdirSync(LOG_DIR)) {
    const m = name.match(/^fortios-(\d{4}-\d{2}-\d{2})\.log$/);
    if (!m || m[1] >= yesterday) continue;
    const src = join(LOG_DIR, name);
    try {
      await pipeline(
        createReadStream(src),
        createGzip({ level: 6 }),
        createWriteStream(`${src}.gz`),
      );
      unlinkSync(src);
      console.log(`[syslog] compressed ${name}`);
    } catch (err) {
      console.error(`gzip failed for ${name}:`, err);
      try {
        unlinkSync(`${src}.gz`);
      } catch {}
    }
  }
}

let analyzerRunning = false;
function runAnalyzer() {
  if (analyzerRunning) return; // guard: never stack runs if one gets slow
  analyzerRunning = true;
  try {
    const proc = Bun.spawn(["bun", join(ROOT, "analyzer", "analyze.ts")], {
      cwd: ROOT,
      stdout: "inherit",
      stderr: "inherit",
    });
    proc.exited.finally(() => {
      analyzerRunning = false;
    });
  } catch (err) {
    analyzerRunning = false;
    console.error("analyzer spawn failed:", err);
  }
}

/**
 * Schedule attendance re-reads the whole corpus (~6s) to rebuild per-talk
 * device counts, so it runs on its own slower cadence rather than every
 * 2-minute analyzer tick. Nothing downstream needs it fresher than this:
 * a talk's number cannot change until the talk is over.
 */
let scheduleRunning = false;
function runScheduleStats() {
  if (scheduleRunning) return;
  scheduleRunning = true;
  try {
    const proc = Bun.spawn(["bun", join(ROOT, "analyzer", "schedule-stats.ts")], {
      cwd: ROOT,
      stdout: "ignore",
      stderr: "inherit",
    });
    proc.exited.finally(() => {
      scheduleRunning = false;
    });
  } catch (err) {
    scheduleRunning = false;
    console.error("schedule-stats spawn failed:", err);
  }
}

/**
 * Movement index for the /track page. Like schedule-stats it re-reads the whole
 * corpus, so it runs on the same slow cadence rather than the 2-minute analyzer
 * tick, and never inside a request handler.
 */
let movementsRunning = false;
function runMovements() {
  if (movementsRunning) return;
  movementsRunning = true;
  try {
    const proc = Bun.spawn(["bun", join(ROOT, "analyzer", "movements.ts")], {
      cwd: ROOT,
      stdout: "ignore",
      stderr: "inherit",
    });
    proc.exited.finally(() => {
      movementsRunning = false;
    });
  } catch (err) {
    movementsRunning = false;
    console.error("movements spawn failed:", err);
  }
}

setInterval(() => {
  runAnalyzer();
  pruneOldLogs();
  compressOldLogs().catch(() => {});
}, ANALYZE_INTERVAL_MS);

setInterval(runScheduleStats, SCHEDULE_INTERVAL_MS);
if (event.privacy.tracker) setInterval(runMovements, SCHEDULE_INTERVAL_MS);

setTimeout(runAnalyzer, 15 * 1000);
setTimeout(runScheduleStats, 30 * 1000);
if (event.privacy.tracker) setTimeout(runMovements, 45 * 1000);
pruneOldLogs();
compressOldLogs().catch(() => {});

setInterval(() => {
  console.log(
    `[syslog] accepted=${stats.accepted} rejected=${stats.rejected} withheld=${stats.withheld} conns=${stats.connections}`,
  );
}, 10 * 60 * 1000);

console.log(
  `[syslog] listening on ${HOST}:${PORT}, masking ${event.privacy.maskDevices ? "on" : "off"}, logs in ${LOG_DIR}`,
);
