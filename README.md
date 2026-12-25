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

It grew out of the site that ran at [HOPE 26](#where-it-comes-from-hope-26), a
real hacker conference. The conference in this repo, Patch Bay, is made up: the
people, the hotel and every log line.

![The front page: the conference name, a scavenger hunt leaderboard and the final numbers](docs/images/front-page.png)

## What it looks like

All of these show the made-up conference.

**The dashboard.** Bandwidth and attendance, read from the firewall's own log.

![Two charts, bandwidth since power-on and devices per day, above four totals](docs/images/charts.png)

**Log search.** Every raw line, searchable. In the archive the search runs in
the visitor's browser.

![Search results for rogue-ap-detected, with the match marked in each raw log line](docs/images/log-search.png)

**The scavenger hunt.** The answers are in the logs, so playing teaches people
to read them.

![Two hunt questions with an answer box, a check button and a hint](docs/images/scavenger-hunt.png)

**The tracker.** Where one device went, from the access points it joined.

![A floor map with a dashed line between two rooms and a playback slider](docs/images/tracker.png)

## Where it comes from: HOPE 26

[HOPE](https://www.hope.net) is the Hackers On Planet Earth conference. HOPE 26
ran from August 14 to 16, 2026, at the New Yorker Hotel in New York. The
volunteers who ran its network put the whole thing on one firewall in monitor
mode, logged everything, blocked almost nothing, and published the logs while
the conference was still going. The site was built live during those days,
against the logs as they came in.

At the closing ceremonies the network team showed what the logs had to say, in a
talk called **"We saw what you did there."** The slides were a page of the site
and read their numbers from the same API that everybody else could use.

[![The first slide: HOPE 26 Network Operations Center, We saw what you did there, 1,781 devices, 2,579,398 log events, 132 countries](docs/images/hope26-closing-slide.png)](https://noc.hope.net/slides)

[Go through the slides](https://noc.hope.net/slides), or
[look around the site](https://noc.hope.net).

| HOPE 26 in numbers | |
| --- | --- |
| Devices on the network | 1,781 |
| Log events | 2,579,398 |
| Data moved | 1.09 TB, over a 1 Gbps line |
| Countries talked to | 132 |
| Access points | 25 |
| Scavenger hunt | 225 questions, 7,405 points |

What the talk was about is also why this kit exists:

- **Every conference network sees this much.** Which rooms your phone was in,
  and which names it looked up, sit in the logs of any network like it. Showing
  people their own trail explains that better than a warning does.
- **Publish the data, not only the conclusions.** The team accused a
  device of taking orders from malware, and it was a VPN app trying out its
  servers. It also nearly reported its own DHCP server as an attacker. Both mistakes went up on the
  site, where anyone could check the work.
- **A random hardware address is not a disguise.** 85 percent of the devices
  used one. A phone that keeps announcing the same name, or keeps the same
  random address all weekend, still leaves one trail.

HOPE has a tradition of publishing raw network data, and HOPE 26 published its
logs as they were. This kit starts out more careful than that: see
[People's data](#peoples-data).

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

`.github/workflows/keep-current.yml` looks for known flaws in the packages every day and updates everything on Tuesdays. An update reaches main only after all of these passed on it. The schedule is off in a copy until you put your GitHub name in that file.

## License

[Apache 2.0](LICENSE). Not made or endorsed by Fortinet; see [NOTICE](NOTICE).
