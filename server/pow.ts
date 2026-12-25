/**
 * A toll on posting a score: the browser has to find a number that makes a
 * hash start with enough zero bits, about a second of work. No account, no
 * cookie, no outside service. The challenge carries its own signature, so
 * nothing is stored until one is spent.
 */
const LIFETIME_MS = 5 * 60_000;
const enc = new TextEncoder();
const toHex = (b: ArrayBuffer) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

const hmacKey = (secret: string) =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

export async function issue(secret: string, difficulty: number, now = Date.now()) {
  const expiresAt = now + LIFETIME_MS;
  const body = `${expiresAt}.${difficulty}.${crypto.randomUUID()}`;
  const mac = toHex(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(body)));
  return { challenge: `${body}.${mac}`, difficulty, expiresAt };
}

export function leadingZeroBits(hash: Uint8Array): number {
  let bits = 0;
  for (const b of hash) {
    if (b === 0) {
      bits += 8;
      continue;
    }
    return bits + Math.clz32(b) - 24;
  }
  return bits;
}

/**
 * `spend` records a challenge id and answers false when it was used before.
 * It has to be atomic: two requests can carry the same solution at once.
 */
export async function redeem(
  secret: string,
  challenge: unknown,
  nonce: unknown,
  spend: (id: string, expiresAt: number) => Promise<boolean>,
  now = Date.now(),
): Promise<string | null> {
  if (typeof challenge !== "string" || typeof nonce !== "string" || challenge.length > 200 || nonce.length > 40)
    return "Challenge required.";
  const cut = challenge.lastIndexOf(".");
  const body = challenge.slice(0, cut);
  const mac = challenge.slice(cut + 1);
  const [expires, difficulty, id] = body.split(".");
  const macBytes = Uint8Array.from(mac.match(/^[0-9a-f]{64}$/) ? mac.match(/../g)! : [], (h) => parseInt(h, 16));
  const real = await crypto.subtle.verify("HMAC", await hmacKey(secret), macBytes, enc.encode(body));
  if (!real) return "Invalid challenge.";
  if (now > Number(expires)) return "Challenge expired. Try again.";
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(challenge + nonce)));
  if (leadingZeroBits(hash) < Number(difficulty)) return "Invalid solution.";
  return (await spend(id, Number(expires))) ? null : "Challenge already used.";
}
