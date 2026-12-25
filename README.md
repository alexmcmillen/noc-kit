# noc-kit

Run your conference's network in public.

noc-kit takes the log feed of a FortiGate and turns it into a website that
attendees can use while the conference runs:

- **A live dashboard:** devices on the network, bandwidth, access points, name
  lookups, the internet knocking on the firewall.
- **Log search:** the raw log lines, searchable from the browser or with curl,
  and free to download.
- **A scavenger hunt:** questions whose answers are in the logs, with a
  leaderboard.
- **Room counts:** how many devices were in the room for each session on the
  schedule.
- **A device tracker:** look up your own phone and see the trail it left.

When the conference is over, `bun run archive` turns the whole thing into an
archive that still answers searches and still takes scavenger hunt scores, and
fits on Cloudflare's free plan.

It grew out of the network of a real hacker conference. The code is the same.
The conference in this repo, Patch Bay, is made up, logs and all.

## Look at it first

You need [Bun](https://bun.sh) 1.3 or newer.

```sh
bun install
bun run demo      # makes two days of made-up logs, then http://127.0.0.1:3000
```

## Use it for your conference

1. Make your own copy: **Use this template** on GitHub, and keep the copy
   **private** until you've read [docs/privacy.md](docs/privacy.md).
2. Edit [`event/`](event). It is the only folder you have to touch.
   [docs/new-year.md](docs/new-year.md) goes through it.
3. Set up the box on the network: [docs/going-live.md](docs/going-live.md).
4. After the last session: [docs/archive.md](docs/archive.md).

## People's data

This tool publishes what devices did on your network. That is the point, and it
is also personal data. The kit starts with the careful setting: device names and
hardware addresses are replaced by made-up ones before a line is ever stored.
Read [docs/privacy.md](docs/privacy.md) before you change that, and tell your
attendees either way.

## How it fits together

```
 FortiGate --syslog--> collector --> daily log files --> analyzer --> JSON files
                                           |                             |
                                           +-------> live server <-------+--> browser
                                           |
                       (afterwards)        +--> bun run archive --> Cloudflare Workers
```

| Folder | What it does |
| --- | --- |
| `event/` | Everything about one conference: names, rooms, access points, schedule, questions |
| `collector/` | Receives syslog, masks it, writes one file per day |
| `analyzer/` | Turns the logs into the dashboard's numbers, room counts and trails |
| `hunt/` | The search engine. Runs on the server while live, in the browser afterwards |
| `server/` | The API, and the live server |
| `site/` | The pages (React) |
| `archive/`, `worker/` | Builds and serves the archive |
| `sample/` | Makes the made-up logs |

## Checks

```sh
bun test
bun run typecheck
bun run leak-check words.txt   # before you make a copy of this public
```

## License

[Apache 2.0](LICENSE). Not made or endorsed by Fortinet; see [NOTICE](NOTICE).
