/**
 * Prints the live site's leaderboard as SQL for the archive's database:
 *
 *   bun run --silent export-scores > scores.sql
 *   npx wrangler d1 execute noc-archive --remote --file scores.sql
 */
import { Database } from "bun:sqlite";
import { dataFile } from "../lib/paths";
import { ALL_SQL, type StoredRow } from "../server/scores";

const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;
const rows = new Database(dataFile("site.sqlite"), { readonly: true }).query(ALL_SQL).all() as StoredRow[];
for (const r of rows)
  console.log(
    `INSERT OR REPLACE INTO scores (handle, points, solved, ids, ts, owner) VALUES (${quote(r.handle)}, ${r.points}, ${r.solved}, ${quote(r.ids)}, ${quote(r.ts)}, ${r.owner ? quote(r.owner) : "NULL"});`,
  );
