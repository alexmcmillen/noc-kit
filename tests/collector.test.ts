import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../lib/paths";

const data = mkdtempSync(join(tmpdir(), "syslog-"));
afterAll(() => rmSync(data, { recursive: true }));
const port = 20_000 + (process.pid % 20_000);
const start = (extra: Record<string, string>) =>
  Bun.spawn(["bun", "collector/receiver.ts"], {
    cwd: ROOT,
    env: { ...process.env, NOC_DATA: data, SYSLOG_PORT: String(port), MASK_KEY: "", ...extra },
    stdout: "pipe",
    stderr: "pipe",
  });
const stored = () => {
  const dir = join(data, "logs");
  return readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8")).join("");
};
async function until(ok: () => boolean) {
  for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(50);
  expect(ok()).toBe(true);
}

test("refuses to start with masking on and no key", async () => {
  const p = start({});
  expect(await p.exited).toBe(1);
  expect(await new Response(p.stderr).text()).toContain("MASK_KEY");
});

test("refuses a public address without a list of senders", async () => {
  const p = start({ MASK_KEY: "0123456789abcdef0123456789abcdef", SYSLOG_HOST: "0.0.0.0", SYSLOG_SENDERS: "" });
  expect(await p.exited).toBe(1);
  expect(await new Response(p.stderr).text()).toContain("SYSLOG_SENDERS");
});

test("takes both framings, drops junk, and stores only masked lines", async () => {
  const p = start({ MASK_KEY: "0123456789abcdef0123456789abcdef" });
  try {
    await until(() => {
      try {
        return Boolean(readdirSync(join(data, "logs")));
      } catch {
        return false;
      }
    });
    let sock: Awaited<ReturnType<typeof Bun.connect>> | null = null;
    for (let i = 0; !sock && i < 100; i++) {
      sock = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } }).catch(() => null);
      if (!sock) await Bun.sleep(50);
    }
    const one = `<133>date=2030-05-18 n=1 dhcp_msg="Ack" mac="a6:11:22:33:44:55" hostname="Adas-Laptop"`;
    const two = `<133>date=2030-05-18 n=2 stamac="a6:11:22:33:44:55" note="café"`;
    sock!.write(`GET / HTTP/1.1\n${one}\n`);
    // Counted in bytes, and split in the middle of a character.
    const framed = Buffer.from(`${Buffer.byteLength(two)} ${two}`);
    const cut = framed.indexOf(0xc3) + 1;
    sock!.write(framed.subarray(0, cut));
    sock!.flush();
    await Bun.sleep(150);
    sock!.write(framed.subarray(cut));
    // A forged second line inside one frame, and an administrator logging in.
    const forged = `<133>date=2030-05-18 n=4 a="x\ndate=2030-05-18 n=5 \u2028 hostname=\"Adas-Laptop\" dhcp_msg=\"Ack\""`;
    sock!.write(`${Buffer.byteLength(forged)} ${forged}`);
    sock!.write(`<133>date=2030-05-18 n=6 type="event" subtype="system" logdesc="Admin login failed" user="root"\n`);
    sock!.write(`<133>date=2030-05-18 n=3 end\n`);
    await until(() => stored().includes("n=3"));
    const text = stored();
    expect(text.trimEnd().split("\n")).toHaveLength(4);
    expect(text).not.toContain("n=6");
    expect(text).not.toContain("\u2028");
    expect(text).toContain("café");
    expect(text).not.toContain("Adas");
    expect(text).not.toContain("a6:11:22:33:44:55");
    sock!.end();
  } finally {
    p.kill();
    await p.exited;
  }
}, 20_000);
