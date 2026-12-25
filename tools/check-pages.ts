/**
 * Opens a running site in headless Chrome, follows its own links, and fails when a
 * page errors, comes up blank, or misses a script, style, font or picture.
 * Usage: bun tools/check-pages.ts http://127.0.0.1:8787 [/more /paths]
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Reply = { result?: any; error?: { message: string } };
type Options = { paths?: string[]; cookies?: { name: string; value: string }[]; limit?: number };

const CHROME = process.env.CHROME_PATH ?? "google-chrome";
const ASSETS = new Set(["Script", "Stylesheet", "Image", "Font"]);

export async function checkPages(origin: string, { paths = [], cookies = [], limit = 40 }: Options = {}): Promise<string[]> {
  const profile = mkdtempSync(join(tmpdir(), "pages-"));
  const chrome = Bun.spawn([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
  try {
    let address = "";
    for (let i = 0; !address; i++) {
      await Bun.sleep(100);
      try {
        const [port, path] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n");
        if (path) address = `ws://127.0.0.1:${port}${path}`;
      } catch {}
      if (i > 200) throw new Error("Chrome did not start");
    }

    const socket = new WebSocket(address);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    let nextId = 0;
    const waiting = new Map<number, (reply: Reply) => void>();
    let onEvent = (_method: string, _params: any) => {};
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data));
      if (message.id) waiting.get(message.id)?.(message);
      else onEvent(message.method, message.params);
    };
    const send = async (method: string, params: object = {}, sessionId?: string) => {
      const id = ++nextId;
      const reply = new Promise<Reply>((resolve) => waiting.set(id, resolve));
      socket.send(JSON.stringify({ id, method, params, sessionId }));
      const { result, error } = await reply;
      if (error) throw new Error(`${method}: ${error.message}`);
      return result;
    };

    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const tab = (method: string, params?: object) => send(method, params, sessionId);
    for (const domain of ["Page", "Runtime", "Network"]) await tab(`${domain}.enable`);
    for (const cookie of cookies) await tab("Network.setCookie", { ...cookie, url: origin, path: "/", secure: true });

    const problems: string[] = [];
    const queue = [...new Set(["/", ...paths])];
    const seen = new Set(queue);
    for (let n = 0; n < queue.length && n < limit; n++) {
      const path = queue[n];
      const issues = new Set<string>();
      let open = 0;
      let quietSince = Date.now();
      let loaded = false;
      onEvent = (method, p) => {
        if (method === "Page.loadEventFired") loaded = true;
        if (method === "Runtime.exceptionThrown") issues.add(p.exceptionDetails.exception?.description?.split("\n")[0] ?? p.exceptionDetails.text);
        if (method === "Network.requestWillBeSent" && !p.redirectResponse) open++;
        if (method === "Network.loadingFinished" || method === "Network.loadingFailed") open = Math.max(0, open - 1);
        if (method === "Network.responseReceived" && p.response.status >= 400 && p.response.url.startsWith(origin)) {
          const page = p.type === "Document" && p.response.url === origin + path;
          if (page || ASSETS.has(p.type)) issues.add(`${p.response.status} for ${p.response.url.slice(origin.length)}`);
        }
        if (method.startsWith("Network.")) quietSince = Date.now();
      };
      await tab("Page.navigate", { url: origin + path });
      // Loaded and quiet for half a second, or ten seconds for pages that keep polling.
      for (const start = Date.now(); Date.now() - start < 10_000; await Bun.sleep(100)) {
        if (loaded && open === 0 && Date.now() - quietSince > 500) break;
      }
      const { result } = await tab("Runtime.evaluate", {
        returnByValue: true,
        expression: `({
          text: document.body?.innerText.trim().length ?? 0,
          broken: [...document.images].filter((i) => i.complete && !i.naturalWidth && i.src.startsWith(location.origin)).map((i) => i.src),
          links: [...document.querySelectorAll("a[href]")].filter((a) => a.origin === location.origin && !a.hasAttribute("download")).map((a) => a.pathname),
        })`,
      });
      const { text, broken, links } = result.value as { text: number; broken: string[]; links: string[] };
      if (text < 20) issues.add(`blank page (${text} characters of text)`);
      for (const src of broken) issues.add(`picture does not load: ${src.slice(origin.length)}`);
      for (const link of links) {
        if (seen.has(link) || /^\/api\/|\.\w{2,5}$/.test(link)) continue;
        seen.add(link);
        queue.push(link);
      }
      console.log(`${issues.size ? "FAIL" : "ok  "} ${path} (${text} characters)`);
      for (const issue of issues) problems.push(`${path}: ${issue}`);
    }
    return problems;
  } finally {
    chrome.kill();
  }
}

if (import.meta.main) {
  const [origin, ...paths] = process.argv.slice(2);
  const problems = await checkPages(origin, { paths });
  if (problems.length) console.error(`\n${problems.join("\n")}`);
  process.exit(problems.length ? 1 : 0);
}
