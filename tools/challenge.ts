/** bun run challenge "the answer": prints the hash to paste into event/challenges.ts. */
import { normalizeAnswer } from "../lib/challenges";

const answer = process.argv.slice(2).join(" ");
if (!answer.trim()) {
  console.error('usage: bun run challenge "the answer"');
  process.exit(1);
}
console.log(new Bun.CryptoHasher("sha256").update(normalizeAnswer(answer)).digest("hex"));
