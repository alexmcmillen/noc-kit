/**
 * Reads the archive's prebuilt blocks. Each day is cut at line ends into
 * blocks of about 8 MB and compressed one by one (tools in archive/build.ts),
 * so a search only downloads the blocks it gets to, and any day can be read
 * backwards.
 */
import type { LogDay, LogSource, Piece } from "./engine";

export type Block = { file: string; start: number; end: number; bytes: number };
export type BlockDay = LogDay & { rawBytes: number; blocks: Block[] };
export type BlockManifest = { version: 1; days: BlockDay[] };

/** Returns a block, still compressed. */
export type FetchBlock = (file: string) => Promise<Uint8Array | ArrayBuffer>;

/** Blocks fetched ahead of the one being searched, and blocks held in memory. */
const AHEAD = 3;
const KEEP = 6;

async function gunzip(data: Uint8Array | ArrayBuffer): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function blockSource(manifest: BlockManifest, fetchBlock: FetchBlock): LogSource {
  const dec = new TextDecoder();
  // Paging through results comes back to the same block again and again.
  const recent = new Map<string, Promise<Uint8Array>>();
  const fetchOne = (b: Block): Promise<Uint8Array> => {
    let hit = recent.get(b.file);
    if (!hit) {
      hit = fetchBlock(b.file).then(gunzip);
      hit.catch(() => recent.delete(b.file));
    }
    recent.delete(b.file);
    recent.set(b.file, hit);
    if (recent.size > KEEP) recent.delete(recent.keys().next().value!);
    return hit;
  };
  const load = (b: Block, next: Block[]): Promise<Uint8Array> => {
    const hit = fetchOne(b);
    // A failure further ahead is reported when the search gets there.
    for (const n of next) fetchOne(n).catch(() => {});
    return hit;
  };

  function* lines(data: Uint8Array, base: number): Generator<Piece> {
    for (let s = 0; s < data.length; ) {
      let nl = data.indexOf(10, s);
      if (nl === -1) nl = data.length;
      const end = Math.min(nl + 1, data.length);
      yield { text: dec.decode(data.subarray(s, nl)), start: base + s, end: base + end };
      s = nl + 1;
    }
  }
  const canSkip = (data: Uint8Array, needle: string) =>
    needle !== "" && !dec.decode(data).toLowerCase().includes(needle);
  const blocksOf = (day: LogDay) =>
    manifest.days.find((d) => d.stem === day.stem)?.blocks ?? [];

  return {
    days: async () => manifest.days,
    canReverse: () => true,

    async *forward(day, from, to, needle) {
      const list = blocksOf(day).filter((b) => b.end > from && b.start < to);
      for (const [i, b] of list.entries()) {
        const data = await load(b, list.slice(i + 1, i + 1 + AHEAD));
        if (canSkip(data, needle)) {
          yield { text: null, start: Math.max(b.start, from), end: Math.min(b.end, to) };
          continue;
        }
        for (const p of lines(data, b.start))
          if (p.start >= from && p.end <= to) yield p;
      }
    },

    async *reverse(day, before, needle) {
      const list = blocksOf(day).filter((b) => b.start < before).reverse();
      for (const [i, b] of list.entries()) {
        const data = await load(b, list.slice(i + 1, i + 1 + AHEAD));
        if (canSkip(data, needle)) {
          yield { text: null, start: b.start, end: Math.min(b.end, before) };
          continue;
        }
        const all = [...lines(data, b.start)];
        for (let i = all.length - 1; i >= 0; i--) if (all[i].end <= before) yield all[i];
      }
    },
  };
}
