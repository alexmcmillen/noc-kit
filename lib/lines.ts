/** Reads a log file, plain or gzipped, one line at a time. */
import { createReadStream } from "node:fs";
import { createGunzip } from "node:zlib";

/**
 * Only a newline ends a line. node:readline also splits at other line
 * separators, which an attendee can put inside a value to forge a line.
 */
export async function* fileLines(path: string): AsyncGenerator<string> {
  const file = createReadStream(path, { highWaterMark: 1 << 18 });
  const stream = path.endsWith(".gz") ? file.pipe(createGunzip()) : file;
  stream.setEncoding("utf8");
  let rest = "";
  for await (const chunk of stream) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    yield* lines;
  }
  if (rest) yield rest;
}
