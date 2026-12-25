/** Reads the daily log files on the NOC box. */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { LOG_NAME } from "../lib/paths";
import type { LogDay, LogSource, Piece } from "./engine";

const NL = 10;
const REV_CHUNK = 4 * 1024 * 1024;

export function listDays(dir: string): LogDay[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const days = new Map<string, LogDay>();
  // A day can be there twice while it is being compressed. The plain file is
  // the complete one, and sorts first.
  for (const n of names.filter((n) => LOG_NAME.test(n)).sort()) {
    const stem = n.replace(/\.log(\.gz)?$/, "");
    if (days.has(stem)) continue;
    const bytes = statSync(join(dir, n)).size;
    const gz = n.endsWith(".gz");
    days.set(stem, { name: n, stem, bytes, gz, rawBytes: gz ? undefined : bytes });
  }
  return [...days.values()];
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

export function fileSource(dir: string): LogSource {
  const dec = new TextDecoder();
  return {
    days: async () => listDays(dir),
    canReverse: (day) => !day.gz,

    /** A last line with no newline yet is still being written, so it waits. */
    async *forward(day, from, to): AsyncGenerator<Piece> {
      const file = Bun.file(join(dir, day.name));
      const stream: ReadableStream<Uint8Array> = day.gz
        ? file.stream().pipeThrough(new DecompressionStream("gzip") as never)
        : file.slice(from).stream();
      let pos = day.gz ? 0 : from;
      let rem: Uint8Array = new Uint8Array(0);
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = concat(rem, value);
          let s = 0;
          for (let nl = chunk.indexOf(NL, s); nl !== -1; nl = chunk.indexOf(NL, s)) {
            const end = pos + (nl - s) + 1;
            if (end > to) return;
            if (pos >= from)
              yield { text: dec.decode(chunk.subarray(s, nl)), start: pos, end };
            pos = end;
            s = nl + 1;
          }
          rem = chunk.slice(s);
        }
        if (day.gz && rem.length && pos >= from && pos + rem.length <= to)
          yield { text: dec.decode(rem), start: pos, end: pos + rem.length };
      } finally {
        await reader.cancel().catch(() => {});
      }
    },

    async *reverse(day, before): AsyncGenerator<Piece> {
      const f = Bun.file(join(dir, day.name));
      let end = Math.min(before, f.size);
      let carry: Uint8Array = new Uint8Array(0);
      let trimmed = false;
      while (end > 0) {
        const at = Math.max(0, end - REV_CHUNK);
        let work = concat(new Uint8Array(await f.slice(at, end).arrayBuffer()), carry);
        end = at;
        if (!trimmed) {
          const lastNl = work.lastIndexOf(NL);
          if (lastNl === -1) {
            carry = work;
            continue;
          }
          work = work.subarray(0, lastNl + 1);
          trimmed = true;
        }
        let lo = 0;
        if (at > 0) {
          // The chunk's first line starts in the chunk before it.
          lo = work.indexOf(NL) + 1;
          carry = work.slice(0, lo);
        }
        const bounds: Array<[number, number]> = [];
        for (let s = lo; s < work.length; ) {
          const nl = work.indexOf(NL, s);
          if (nl === -1) break;
          bounds.push([s, nl]);
          s = nl + 1;
        }
        for (let j = bounds.length - 1; j >= 0; j--) {
          const [a, b] = bounds[j];
          yield { text: dec.decode(work.subarray(a, b)), start: at + a, end: at + b + 1 };
        }
      }
    },
  };
}
