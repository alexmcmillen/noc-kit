import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { event } from "../../event/config";
import RichText from "../components/rich-text";
import { venueTime } from "../lib/format";
import FloorMap, { type ApMarker, type PathNode } from "../components/floor-map";

/**
 * Pick a device by inside IP, DHCP name or MAC and watch it walk the building,
 * using the access point it was on as a position fix. The caveats stay on the
 * page, next to the data.
 */

const APS: ApMarker[] = Object.entries(event.accessPoints).map(([sn, a]) => ({ sn, ...a }));

type Segment = {
  sn: string;
  ap_name: string;
  room: string;
  floor: string;
  first_ts: number;
  last_ts: number;
  minutes: number;
  events: number;
  best_signal: number | null;
  bands: string[];
  floor_change: boolean;
};

/** Server-side minimum overlap for a session to count as presence. */
const TALK_MIN_MINUTES = 5;

type Talk = {
  id: string;
  title: string;
  type: string;
  room: string;
  room_key: string;
  persons: string[];
  day: string;
  start_local: string;
  start_utc: string;
  start_ms: number;
  length_minutes: number;
  minutes_present: number;
  coverage_pct: number;
  shared_room: boolean;
  concurrent?: string[];
  url: string | null;
};

type Identity = {
  ip: string | null;
  days: string[];
  day_count: number;
  mac_count: number;
  randomized: boolean;
  rotated: boolean;
  other_macs: string[];
  distinct_aps: number;
};

type Device = {
  mac: string;
  ip: string | null;
  name: string | null;
  randomized_mac: boolean;
  first_ts: number;
  last_ts: number;
  distinct_aps: number;
  days?: string[];
  segments: Segment[];
  talks?: Talk[];
  identity?: Identity | null;
};

type Candidate = {
  mac: string;
  name: string | null;
  ip: string | null;
  first_ts: number;
  last_ts: number;
  distinct_aps: number;
};

type TrackResponse =
  | { resolved: true; by: "mac" | "ip" | "name"; device: Device; lease_ts?: number; generated_at: string }
  | { resolved: false; candidates?: Candidate[]; reason?: string; truncated?: boolean }
  | { status: "pending" }
  | { error: string };

function usePrefersReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduce(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return reduce;
}

const clock = (ms: number) => venueTime(ms);
const dayAndClock = (ms: number) =>
  venueTime(ms, { weekday: "short", hour: "numeric", minute: "2-digit" });

/** "2030-05-18" -> "Sat 5/18". */
function dayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  const wd = new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short" });
  return `${wd} ${m}/${d}`;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border border-emerald-800/60 bg-black/40 p-5 md:p-6">
      <h2 className="mb-4 text-sm font-bold uppercase tracking-[0.25em] text-emerald-300">
        <span className="text-emerald-600">## </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function SummaryRow({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-emerald-900/50 py-2 last:border-b-0 sm:flex-row sm:items-baseline">
      <span className="w-44 shrink-0 text-emerald-500">{k}</span>
      <span className="text-emerald-100">{v}</span>
    </div>
  );
}

/** Path nodes for the map: one per segment, positioned via the AP coord list. */
function buildPath(device: Device): PathNode[] {
  const byId = new Map(APS.map((a) => [a.sn, a]));
  const nodes: PathNode[] = [];
  device.segments.forEach((s, i) => {
    const ap = byId.get(s.sn);
    if (!ap) return;
    nodes.push({
      step: i + 1,
      sn: s.sn,
      floor: s.floor,
      x: ap.x,
      y: ap.y,
      ap_name: s.ap_name,
      room: s.room,
    });
  });
  return nodes;
}

function mostTimeRoom(device: Device): { room: string; minutes: number } | null {
  const by = new Map<string, number>();
  for (const s of device.segments) {
    if (s.room === "NOC") continue;
    by.set(s.room, (by.get(s.room) ?? 0) + s.minutes);
  }
  let best: { room: string; minutes: number } | null = null;
  for (const [room, minutes] of by) {
    if (!best || minutes > best.minutes) best = { room, minutes };
  }
  return best;
}

export default function Track() {
  const reduceMotion = usePrefersReducedMotion();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<TrackResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [floor, setFloor] = useState(event.floors[0].id);
  const [activeStep, setActiveStep] = useState(0);
  const [playing, setPlaying] = useState(false);

  const device =
    result && "resolved" in result && result.resolved ? result.device : null;
  const path = device ? buildPath(device) : [];

  // Reset playback and pick the starting floor when a device resolves.
  useEffect(() => {
    if (!device) return;
    setActiveStep(device.segments.length);
    setPlaying(false);
    const last = device.segments[device.segments.length - 1];
    if (last) setFloor(last.floor);
  }, [device]);

  // Playback: reveal one segment at a time.
  useEffect(() => {
    if (!playing || !device) return;
    const total = device.segments.length;
    const t = setInterval(() => {
      setActiveStep((s) => {
        if (s >= total) {
          setPlaying(false);
          return total;
        }
        return s + 1;
      });
    }, 700);
    return () => clearInterval(t);
  }, [playing, device]);

  // Follow the path across floors during playback.
  useEffect(() => {
    if (!playing || !device) return;
    const cur = device.segments[activeStep - 1];
    if (cur) setFloor(cur.floor);
  }, [activeStep, playing, device]);

  async function runQuery(q: string) {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLoading(true);
    setResult(null);
    try {
      const r = await fetch(`/api/track?q=${encodeURIComponent(trimmed)}`, {
        headers: { Accept: "application/json" },
      });
      setResult((await r.json()) as TrackResponse);
    } catch {
      setResult({ error: "lookup failed, try again" });
    } finally {
      setLoading(false);
    }
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    runQuery(query);
  }

  /**
   * Deep link support: /track?q=192.168.x.x runs the lookup on load, so the
   * dashboard, the wall, and the hunt can point straight at a device the way
   * every other panel already links into the hunt.
   */
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q");
    if (!q) return;
    setQuery(q);
    runQuery(q);
    // Intentionally mount-only: later edits belong to the visitor, not the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const floorCount = (id: string) => device?.segments.filter((s) => s.floor === id).length ?? 0;
  const floorLabel = (id: string) => event.floors.find((f) => f.id === id)?.label ?? id;

  const topRoom = device ? mostTimeRoom(device) : null;
  const allBands = device
    ? [...new Set(device.segments.flatMap((s) => s.bands))].sort()
    : [];
  const current = device?.segments[device.segments.length - 1] ?? null;

  return (
    <main className="min-h-screen bg-[#050a06] font-mono text-emerald-100 selection:bg-emerald-400 selection:text-black">
      <div className="pointer-events-none fixed inset-0 bg-[repeating-linear-gradient(0deg,rgba(0,0,0,0.25)_0px,rgba(0,0,0,0.25)_1px,transparent_1px,transparent_3px)]" />
      <div className="relative mx-auto max-w-4xl px-4 py-8 md:px-6 md:py-12">
        <header className="mb-6">
          <nav className="flex flex-wrap gap-4 text-xs">
            <Link to="/" className="text-emerald-600 hover:text-emerald-300">
              &larr; back to the NOC
            </Link>
            <Link to="/hunt" className="text-amber-500/80 hover:text-amber-300">
              🔎 hunt
            </Link>
            <Link to="/dataset" className="text-amber-500/80 hover:text-amber-300">
              ⬇ dataset
            </Link>
            <Link to="/api" className="text-amber-500/80 hover:text-amber-300">
              api
            </Link>
          </nav>
          <h1 className="mt-3 text-2xl font-bold uppercase tracking-[0.25em] text-emerald-300 [text-shadow:0_0_10px_rgba(52,211,153,0.5)]">
            <span className="text-emerald-600">## </span>Movement Tracker
          </h1>
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-emerald-500">
            Pick a device and watch it walk the building. Every time a client
            joins an access point, the controller logs which one, so the
            sequence is a rough path. Any conference network's controller logs
            hold this. Here the people who run the network show it, instead of
            it being found out later.
          </p>
        </header>

        <form onSubmit={onSubmit} className="mb-6">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`${event.insideNetworks[0]}x.x, a device name, or a MAC`}
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              className="flex-1 border border-emerald-700 bg-black/60 px-3 py-2 text-sm text-emerald-100 placeholder:text-emerald-800 focus:border-emerald-400 focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading}
              className="border border-emerald-600 bg-emerald-950/40 px-5 py-2 text-sm uppercase tracking-widest text-emerald-200 hover:border-emerald-400 hover:text-emerald-100 disabled:opacity-50"
            >
              {loading ? "scanning" : "track"}
            </button>
          </div>
        </form>

        {/* Empty state / explainer */}
        {!result && !loading && (
          <div className="space-y-4">
            <Section title="What this is">
              <div className="space-y-3 text-sm leading-relaxed text-emerald-400">
                <p>
                  Search by the internal IP the network handed your device
                  (everything is behind NAT, so it looks like{" "}
                  <code className="text-emerald-300">{event.insideNetworks[0]}x.x</code>), by the
                  device name your OS advertises over DHCP, or by MAC.
                </p>
                <p>
                  We resolve one device at a time. There is no list of everyone,
                  no autocomplete over all names, and no browsable directory of
                  who is who. You look up a device you already know, the way you
                  would look up your own.
                </p>
              </div>
            </Section>
            <Section title="Read this first">
              <ul className="space-y-2 text-sm leading-relaxed text-emerald-400">
                <li>
                  <span className="text-emerald-600">* </span>
                  Most phones and laptops use a randomized MAC address. That does
                  not hide much here: the address is picked once per network and
                  kept, so it still draws one trail for the whole conference.
                </li>
                <li>
                  <span className="text-emerald-600">* </span>
                  DHCP leases get reused, so an IP can point at different devices
                  at different times. When you search by IP we tell you when that
                  lease was current.
                </li>
                <li>
                  <span className="text-emerald-600">* </span>
                  This is a position fix by association, not a GPS track. It
                  tells you which AP a device talked to, which is roughly where
                  it was, not exactly where it stood.
                </li>
                {event.copy?.trackerNote && (
                  <li>
                    <span className="text-emerald-600">* </span>
                    <RichText text={event.copy.trackerNote} />
                  </li>
                )}
              </ul>
            </Section>
          </div>
        )}

        {/* Not found / pending / error */}
        {result && "error" in result && (
          <Section title="No result">
            <p className="text-sm text-emerald-400">{result.error}</p>
          </Section>
        )}
        {result && "status" in result && result.status === "pending" && (
          <Section title="Warming up">
            <p className="text-sm text-emerald-400">
              The movement index has not been built yet. Give it a few minutes
              and try again.
            </p>
          </Section>
        )}
        {result && "resolved" in result && !result.resolved && !result.candidates && (
          <Section title="No match">
            <p className="text-sm text-emerald-400">
              {result.reason ?? "no device matches that"}. Try an inside IP, a
              device name, or a MAC.
            </p>
          </Section>
        )}

        {/* Candidate picker */}
        {result && "resolved" in result && !result.resolved && result.candidates && (
          <Section title="Which one?">
            <p className="mb-3 text-xs text-emerald-500">
              Several devices match that name. Pick the one you meant.
            </p>
            <ul className="space-y-2">
              {result.candidates.map((c) => (
                <li key={c.mac}>
                  <button
                    onClick={() => {
                      setQuery(c.mac);
                      runQuery(c.mac);
                    }}
                    className="w-full border border-emerald-900/60 bg-black/30 p-3 text-left text-xs hover:border-emerald-500/70 hover:bg-emerald-950/30"
                  >
                    <span className="text-emerald-200">{c.name ?? "(unnamed)"}</span>{" "}
                    <span className="text-emerald-600">{c.mac}</span>
                    <span className="block text-emerald-500">
                      {c.ip ?? "no lease"} &middot; {c.distinct_aps} APs &middot;{" "}
                      {clock(c.first_ts)} to {clock(c.last_ts)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {/* Resolved device */}
        {device && (
          <div className="space-y-6">
            <Section title="Device">
              <div className="text-sm">
                <SummaryRow
                  k="name"
                  v={device.name ?? <span className="text-emerald-600">no DHCP name advertised</span>}
                />
                <SummaryRow k="mac" v={device.mac} />
                <SummaryRow
                  k="internal ip"
                  v={device.ip ?? <span className="text-emerald-600">unknown</span>}
                />
                {result && "resolved" in result && result.resolved && result.by === "ip" && result.lease_ts && (
                  <SummaryRow
                    k="lease current as of"
                    v={dayAndClock(result.lease_ts)}
                  />
                )}
                <SummaryRow
                  k="randomized mac"
                  v={
                    device.randomized_mac ? (
                      <span className="text-amber-300">
                        yes, a private address, but chosen once and kept
                      </span>
                    ) : (
                      <span className="text-emerald-300">
                        no, this looks like a real hardware address
                      </span>
                    )
                  }
                />
                <SummaryRow k="first seen" v={dayAndClock(device.first_ts)} />
                <SummaryRow k="last seen" v={dayAndClock(device.last_ts)} />
                {device.days && device.days.length > 0 && (
                  <SummaryRow
                    k="days present"
                    v={
                      <span className="tabular-nums">
                        {device.days.map((d) => dayLabel(d)).join(", ")}
                      </span>
                    }
                  />
                )}
                <SummaryRow k="distinct APs" v={String(device.distinct_aps)} />
                {device.talks && device.talks.length > 0 && (
                  <SummaryRow
                    k="sessions sat through"
                    v={`${device.talks.length}, about ${device.talks.reduce(
                      (s, t) => s + t.minutes_present,
                      0,
                    )} min in scheduled rooms`}
                  />
                )}
                {topRoom && (
                  <SummaryRow
                    k="most time in"
                    v={`${topRoom.room} (about ${topRoom.minutes} min)`}
                  />
                )}
                {current && (
                  <SummaryRow
                    k="last AP"
                    v={`${current.ap_name}, ${floorLabel(current.floor)}`}
                  />
                )}
                {allBands.length > 0 && (
                  <SummaryRow k="bands seen" v={allBands.join(", ")} />
                )}
              </div>

              {device.identity &&
                (device.identity.day_count >= 2 || device.identity.rotated) && (
                  <div className="mt-4 border border-amber-600/60 bg-amber-950/20 p-3 text-xs leading-relaxed text-amber-200">
                    <p className="font-bold uppercase tracking-widest text-amber-300">
                      randomization did not hide this
                    </p>
                    {device.identity.rotated ? (
                      <p className="mt-2">
                        This device changed its MAC address{" "}
                        {device.identity.mac_count} times, but the DHCP server
                        handed it the same IP ({device.identity.ip}) each time,
                        so every session stitches back into one trail across{" "}
                        {device.identity.day_count}{" "}
                        {device.identity.day_count === 1 ? "day" : "days"} and{" "}
                        {device.identity.distinct_aps} access points. The other
                        addresses: {device.identity.other_macs.join(", ")}.
                      </p>
                    ) : (
                      <p className="mt-2">
                        {device.identity.randomized
                          ? "This is a randomized MAC, but randomized is not rotating. iOS and Android pick one private address per network and keep it, "
                          : "This is a hardware MAC, "}
                        so the same identity was here on{" "}
                        {device.identity.day_count} separate days across{" "}
                        {device.identity.distinct_aps} access points. A stable
                        MAC and a long DHCP lease are all it takes to follow a
                        device around for the whole event.
                      </p>
                    )}
                  </div>
                )}
            </Section>

            {path.length === 0 ? (
              <Section title="Map">
                <p className="text-sm text-emerald-500">
                  This device has log activity but none of it landed on a mapped
                  AP, so there is nothing to draw.
                </p>
              </Section>
            ) : (
              <Section title="Path">
                <div className="mb-4 flex flex-wrap items-center gap-2">
                  {event.floors.map(({ id: f, label }) => (
                    <button
                      key={f}
                      onClick={() => setFloor(f)}
                      className={`border px-3 py-1 text-xs uppercase tracking-widest ${
                        floor === f
                          ? "border-emerald-400 bg-emerald-950/50 text-emerald-100"
                          : "border-emerald-800/60 text-emerald-500 hover:border-emerald-600"
                      }`}
                    >
                      {label}
                      <span className="ml-2 text-emerald-600">{floorCount(f)}</span>
                    </button>
                  ))}
                  <span className="ml-auto text-[11px] text-emerald-600">
                    amber numbers are the step order
                  </span>
                </div>

                <div className="border border-emerald-900/50 bg-black/40">
                  <FloorMap
                    floor={floor}
                    aps={APS}
                    path={path}
                    activeStep={activeStep}
                    reduceMotion={reduceMotion}
                  />
                </div>

                {/* Playback scrubber */}
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    onClick={() => {
                      if (playing) {
                        setPlaying(false);
                      } else {
                        if (activeStep >= device.segments.length) setActiveStep(1);
                        setPlaying(true);
                      }
                    }}
                    className="border border-emerald-600 bg-emerald-950/40 px-4 py-1 text-xs uppercase tracking-widest text-emerald-200 hover:border-emerald-400"
                  >
                    {playing ? "pause" : "play"}
                  </button>
                  <input
                    type="range"
                    min={1}
                    max={device.segments.length}
                    value={activeStep || 1}
                    onChange={(e) => {
                      setPlaying(false);
                      setActiveStep(Number(e.target.value));
                    }}
                    className="flex-1 accent-emerald-400"
                    aria-label="Playback position"
                  />
                  <span className="text-xs tabular-nums text-emerald-500">
                    step {activeStep} / {device.segments.length}
                  </span>
                </div>
              </Section>
            )}

            {/* Talks the device sat through */}
            {device.talks && device.talks.length > 0 && (
              <Section title="Talks in the room">
                <p className="mb-3 text-xs leading-relaxed text-emerald-500">
                  The published schedule joined to where this device actually
                  was. This is presence during a session, not attendance: the
                  hallway outside a room uses the same radios as the seats,
                  and a phone in a bag counts the same as a rapt listener.
                </p>
                <ul className="space-y-2">
                  {device.talks.map((t) => (
                    <li
                      key={`${t.room_key}-${t.start_utc}`}
                      className="border border-emerald-900/60 bg-emerald-950/20 p-3"
                    >
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span className="text-[11px] tabular-nums text-emerald-600">
                          {venueTime(t.start_ms, { weekday: "short" })}{" "}
                          {t.start_local}
                        </span>
                        <span className="text-sm text-emerald-100">
                          {t.url ? (
                            <a
                              href={t.url}
                              target="_blank"
                              rel="noreferrer"
                              className="underline decoration-emerald-800 hover:text-emerald-300"
                            >
                              {t.title}
                            </a>
                          ) : (
                            t.title
                          )}
                        </span>
                        <span className="text-[11px] uppercase tracking-widest text-emerald-700">
                          {t.type}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-baseline gap-x-3 text-[11px] tabular-nums text-emerald-500">
                        <span>
                          <span className="text-emerald-200">
                            {t.minutes_present} min
                          </span>{" "}
                          of {t.length_minutes}
                        </span>
                        <span className="text-emerald-700">{t.room}</span>
                        {t.coverage_pct >= 90 && (
                          <span className="text-amber-500/90">
                            stayed the whole way
                          </span>
                        )}
                        {t.coverage_pct < 35 && (
                          <span className="text-emerald-700">looked in</span>
                        )}
                      </div>
                      {t.persons && t.persons.length > 0 && (
                        <p className="mt-1 text-[11px] text-emerald-700">
                          {t.persons.join(", ")}
                        </p>
                      )}
                      {t.concurrent && t.concurrent.length > 0 && (
                        <p className="mt-2 text-[11px] leading-relaxed text-emerald-600">
                          These share the room's radios and ran at the same
                          time, so we cannot tell which one it was:{" "}
                          <span className="text-emerald-400">
                            {t.concurrent.join(", ")}
                          </span>
                          .
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-[11px] leading-relaxed text-emerald-700">
                  Only sessions with at least {TALK_MIN_MINUTES} minutes of
                  overlap are listed, and nothing here sees a room without an access
                  point in it.
                </p>
              </Section>
            )}

            {/* Timeline */}
            <Section title="Timeline">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-widest text-emerald-600">
                      <th className="pr-3 font-normal">#</th>
                      <th className="pr-3 font-normal">venue time</th>
                      <th className="pr-3 font-normal">room</th>
                      <th className="pr-3 font-normal">AP</th>
                      <th className="pr-3 text-right font-normal">fl</th>
                      <th className="pr-3 text-right font-normal">dwell</th>
                      <th className="text-right font-normal">signal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {device.segments.map((s, i) => (
                      <tr
                        key={i}
                        className={`border-t border-emerald-900/40 ${
                          i + 1 === activeStep ? "bg-amber-950/20" : ""
                        }`}
                      >
                        <td className="py-1 pr-3 text-amber-400">{i + 1}</td>
                        <td className="pr-3 text-emerald-300">{clock(s.first_ts)}</td>
                        <td className="pr-3 text-emerald-200">
                          {s.floor_change && (
                            <span className="mr-1 text-amber-500" title="floor change">
                              ↕
                            </span>
                          )}
                          {s.room}
                        </td>
                        <td className="pr-3 text-emerald-500">{s.ap_name}</td>
                        <td className="pr-3 text-right text-emerald-500">{s.floor}</td>
                        <td className="pr-3 text-right text-emerald-400">
                          {s.minutes}m
                        </td>
                        <td className="text-right text-emerald-500">
                          {s.best_signal !== null && s.best_signal < 0
                            ? `${s.best_signal} dBm`
                            : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-[11px] leading-relaxed text-emerald-700">
                Dwell is the gap between the first and last association at that
                AP, rounded to a minute. Short hops that a still device makes to
                neighbouring APs are collapsed out, so this is a walk, not probe
                jitter. A ↕ marks a floor change.
              </p>
            </Section>
          </div>
        )}

        <footer className="mt-10 border-t border-emerald-900/60 pt-6 text-center text-xs text-emerald-700">
          <p>
            One device at a time, from the same logs everyone can{" "}
            <Link to="/hunt" className="underline decoration-emerald-900 hover:text-emerald-400">
              hunt
            </Link>{" "}
            and{" "}
            <Link to="/dataset" className="underline decoration-emerald-900 hover:text-emerald-400">
              download
            </Link>
            . Encrypt your traffic. Rotate your MAC. Treat every network as
            hostile, including ours.
          </p>
        </footer>
      </div>
    </main>
  );
}
