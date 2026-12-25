/** Runs archive searches off the page's own thread. One search at a time. */
import { blockSource, type BlockManifest } from "../../hunt/blocks";
import { BROWSER_LIMITS, hunt, type HuntParams } from "../../hunt/engine";

export type FromWorker =
  | { kind: "fetched"; bytes: number }
  | { kind: "result"; id: number; result: Awaited<ReturnType<typeof hunt>> }
  | { kind: "failed"; id: number };

const post = (m: FromWorker) => self.postMessage(m);

async function get(path: string): Promise<Response> {
  const res = await fetch(`/_blocks/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res;
}
let source: Promise<ReturnType<typeof blockSource>> | null = null;
const open = () =>
  (source ??= get("manifest.json")
    .then((r) => r.json() as Promise<BlockManifest>)
    .then((m) =>
      blockSource(m, async (file) => {
        const data = await (await get(file)).arrayBuffer();
        post({ kind: "fetched", bytes: data.byteLength });
        return data;
      }),
    ));

self.onmessage = async (e: MessageEvent<{ id: number; params: HuntParams }>) => {
  const { id, params } = e.data;
  try {
    post({ kind: "result", id, result: await hunt(await open(), params, BROWSER_LIMITS) });
  } catch (err) {
    console.error(err);
    source = null;
    post({ kind: "failed", id });
  }
};
