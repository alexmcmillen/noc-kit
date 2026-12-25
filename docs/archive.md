# After the conference

The archive keeps the site useful with no server: every page, log search, the
tracker, downloads and the scavenger hunt with its leaderboard. No new logs come
in. It runs on Cloudflare Workers, and a conference of a few thousand people
fits on the free plan.

What changes for visitors:

- **Search** runs in their browser. It downloads the logs in blocks of about
  half a megabyte as it needs them, and stops to ask after 30 MB.
- **The live tail** and **searching over the API** are gone. Scripts can
  download the day files instead.

## 1. Build it

On the NOC box, with the last logs in:

```sh
bun run archive
```

It writes `dist-archive/`, next to the running site and not over it. Anywhere else, get the logs first:
`bun run fetch-logs https://noc.example.org`.

If the live site already showed final numbers that you want to keep word for
word, save them as `event/final/telemetry.json` before you build.

## 2. Make the two stores

```sh
npx wrangler r2 bucket create noc-archive-logs
npx wrangler d1 create noc-archive
cp wrangler.example.jsonc wrangler.jsonc    # then put in the id that d1 printed
npx wrangler d1 migrations apply noc-archive --remote
```

Copy the daily files into the bucket, under their own names. `wrangler r2 object
put noc-archive-logs/<name> --remote --file data/logs/<name>` takes files up to
300 MB. For larger ones, use rclone with an R2 key.

Bring the leaderboard over:

```sh
bun run --silent export-scores > scores.sql
npx wrangler d1 execute noc-archive --remote --file scores.sql
```

## 3. Put it up at a test address

```sh
npx wrangler secret put NOC_SECRET          # openssl rand -hex 32
npx wrangler deploy
```

It answers at `noc-archive.<your account>.workers.dev`. Search engines are kept
out while `NOINDEX` is `"1"` in `wrangler.jsonc`.

Compare it with the live site: the numbers on the front page, a few searches, a
few devices, and the checksum of a downloaded day.

## 4. Switch

Take `NOINDEX` out, add your domain to `wrangler.jsonc` under `routes`, and
deploy. Leave the old box running until the new address has answered for a day.
Then delete `MASK_KEY`, and keep a copy of `data/` that only you can open.
