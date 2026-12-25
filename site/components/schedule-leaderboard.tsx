import { useEffect, useMemo, useState } from "react";
import { event } from "../../event/config";
import { ARCHIVE } from "../lib/mode";
import HuntLink from "./hunt-link";

function Note({ text }: { text?: string }) {
  return text ? <p className="mb-3 text-[11px] text-emerald-700">{text}</p> : null;
}

/**
 * "Which talk packed the room" measured from the APs rather than guessed.
 *
 * Ranking is on peak concurrent devices, not unique devices, because unique
 * counts reward duration: an eight-hour village would beat every 50-minute
 * talk on foot traffic alone. Peak answers the question people actually mean.
 *
 * Where several scheduled things share the same radios (Workshop A and
 * B side by side off one access point, several villages in one hall) the
 * measurement cannot tell them apart, so those are grouped into one row and
 * labelled instead of being ranked against each other on identical numbers.
 */

const POLL_MS = 5 * 60 * 1000;

type Ev = {
  id: string;
  title: string;
  type: string;
  room: string;
  room_key: string;
  persons: string[];
  day: string;
  start_local: string;
  start_utc: string;
  minutes: number;
  devices: number;
  peak: number;
  resolution: "exact" | "shared";
  cohort: string;
  url: string | null;
  ended: boolean;
};

type Stats = {
  generated_at?: string;
  rooms?: Record<string, string[]>;
  events?: Ev[];
};

/** AP names per room, for the hunt deep link on a row. */
function roomQuery(rooms: Record<string, string[]> | undefined, key: string) {
  const first = rooms?.[key]?.[0];
  return first ? `ap="${first}"` : `subtype="wireless"`;
}

function dayLabel(d: string): string {
  const [, , dd] = d.split("-");
  const wd = new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    timeZone: "UTC",
  });
  return `${wd} ${dd}`;
}

type Row = {
  key: string;
  titles: string[];
  persons: string[];
  room: string;
  room_key: string;
  day: string;
  start_local: string;
  minutes: number;
  peak: number;
  devices: number;
  resolution: "exact" | "shared";
};

/** Collapse cohorts (same room, same window) into a single measured row. */
function toRows(events: Ev[]): Row[] {
  const by = new Map<string, Ev[]>();
  for (const e of events) {
    const a = by.get(e.cohort) ?? [];
    a.push(e);
    by.set(e.cohort, a);
  }
  return [...by.values()].map((group) => {
    const f = group[0];
    return {
      key: f.cohort,
      titles: group.map((g) => g.title),
      persons: [...new Set(group.flatMap((g) => g.persons))].slice(0, 3),
      room: group.length > 1 ? f.room_key : f.room,
      room_key: f.room_key,
      day: f.day,
      start_local: f.start_local,
      minutes: f.minutes,
      peak: f.peak,
      devices: f.devices,
      resolution: f.resolution,
    };
  });
}

function Board({
  rows,
  rooms,
  limit,
}: {
  rows: Row[];
  rooms: Record<string, string[]> | undefined;
  limit: number;
}) {
  const [all, setAll] = useState(false);
  const ranked = [...rows].sort((a, b) => b.peak - a.peak || b.devices - a.devices);
  const shown = all ? ranked : ranked.slice(0, limit);
  const max = ranked[0]?.peak || 1;

  if (ranked.length === 0) {
    return (
      <p className="text-xs text-emerald-700">
        Nothing has finished in this category yet.
      </p>
    );
  }

  return (
    <>
      <ol className="space-y-2">
        {shown.map((r, i) => {
          const rank = ranked.filter((o) => o.peak > r.peak).length + 1;
          return (
            <li key={r.key} className="flex items-start gap-3">
              <span className="w-6 shrink-0 pt-0.5 text-right text-xs tabular-nums text-emerald-700">
                {rank}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  {r.titles.map((t, j) => (
                    <span
                      key={j}
                      className="text-sm font-bold text-emerald-100"
                    >
                      {t}
                      {j < r.titles.length - 1 && (
                        <span className="font-normal text-emerald-700"> +</span>
                      )}
                    </span>
                  ))}
                </div>
                <p className="text-[11px] text-emerald-600">
                  <HuntLink q={roomQuery(rooms, r.room_key)}>{r.room}</HuntLink>
                  {" · "}
                  {dayLabel(r.day)} {r.start_local} · {r.minutes} min
                  {r.persons.length > 0 && (
                    <span className="text-emerald-700">
                      {" · "}
                      {r.persons.join(", ")}
                    </span>
                  )}
                  {r.resolution === "shared" && (
                    <span
                      className="text-amber-600"
                      title="Several scheduled things share these APs, so this number covers all of them together."
                    >
                      {" · shared APs"}
                    </span>
                  )}
                </p>
                <div
                  className="mt-1 h-1.5 w-full bg-emerald-950"
                  role="img"
                  aria-label={`peak ${r.peak} devices`}
                >
                  <div
                    className="h-full bg-emerald-500"
                    style={{ width: `${Math.max(2, (r.peak / max) * 100)}%` }}
                  />
                </div>
              </div>
              <div className="w-24 shrink-0 text-right">
                <div className="text-lg font-bold tabular-nums leading-none text-emerald-200">
                  {r.peak}
                </div>
                <div className="text-[10px] uppercase tracking-wider text-emerald-700">
                  peak
                </div>
                <div className="mt-1 text-[10px] tabular-nums text-emerald-600">
                  {r.devices} through
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {ranked.length > limit && (
        <button
          onClick={() => setAll((v) => !v)}
          className="mt-3 text-[11px] uppercase tracking-widest text-emerald-600 underline decoration-dotted hover:text-amber-300"
        >
          {all ? "show top " + limit : `show all ${ranked.length}`}
        </button>
      )}
    </>
  );
}

export default function ScheduleLeaderboard() {
  const [stats, setStats] = useState<Stats | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch("/api/schedule-stats", { headers: { accept: "application/json" } })
        .then((r) => r.json())
        .then((d) => alive && setStats(d))
        .catch(() => {});
    load();
    const t = ARCHIVE ? undefined : setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const { talks, workshops, villages, live, counted } = useMemo(() => {
    const evs = stats?.events ?? [];
    const done = evs.filter((e) => e.ended && e.peak > 0);
    const now = evs.filter((e) => !e.ended && e.peak > 0);
    return {
      talks: toRows(done.filter((e) => e.type !== "Workshop" && e.type !== "Village")),
      workshops: toRows(done.filter((e) => e.type === "Workshop")),
      villages: toRows(done.filter((e) => e.type === "Village")),
      live: toRows(now),
      counted: done.length,
    };
  }, [stats]);

  if (!stats || counted === 0) {
    return (
      <section className="border border-emerald-800/60 bg-black/40 p-5 md:p-6">
        <h2 className="mb-4 text-sm font-bold uppercase tracking-[0.25em] text-emerald-300">
          <span className="text-emerald-600">## </span>Room Leaderboard
        </h2>
        <p className="text-xs text-emerald-700">
          Waiting on the first finished session.
        </p>
      </section>
    );
  }

  return (
    <section className="border border-emerald-800/60 bg-black/40 p-5 md:p-6">
      <h2 className="mb-1 text-sm font-bold uppercase tracking-[0.25em] text-emerald-300">
        <span className="text-emerald-600">## </span>Room Leaderboard
      </h2>
      <p className="mb-4 text-[11px] uppercase tracking-[0.2em] text-emerald-700">
        which sessions actually packed the room, measured by the APs
      </p>

      <p className="mb-5 text-xs leading-relaxed text-emerald-600">
        We joined the{" "}
        <a
          href={event.scheduleUrl ?? event.homeUrl}
          className="text-amber-500/90 underline decoration-dotted hover:text-amber-300"
        >
          {event.name} schedule
        </a>{" "}
        to the access points covering each room and counted the devices in the
        room while each session ran. Ranking is on{" "}
        <span className="text-emerald-300">peak devices at once</span>, not total
        foot traffic, because an all-day village would otherwise beat every talk
        on duration alone. Schedule times are venue time, the logs are UTC, and the
        conversion uses the offset published in the schedule feed.
      </p>

      <p className="mb-5 text-xs leading-relaxed text-emerald-600">
        Read the order, not the decimal. Wifi gear only talks when it has
        something to say, so occupancy has to be inferred from association and
        roaming events rather than counted directly, and the absolute numbers
        move by roughly a third depending on how long we assume a quiet device
        stayed put. The <span className="text-emerald-300">ranking barely
        moves at all</span>: this was tested on a real conference, and the same talks
        held the same places under every assumption. Also worth saying plainly, this
        counts devices and not humans. Some of you carry three, plenty of you
        carry none on purpose. {event.copy?.rooms}
      </p>

      {live.length > 0 && (
        <div className="mb-6 border border-amber-700/60 bg-amber-950/20 p-3">
          <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-amber-300">
            ▶ happening now
          </p>
          <Board rows={live} rooms={stats.rooms} limit={4} />
        </div>
      )}

      <div className="space-y-7">
        <div>
          <h3 className="mb-3 text-xs font-bold uppercase tracking-[0.2em] text-emerald-400">
            Top talks
          </h3>
          <Note text={event.talkNotes.talks} />
          <Board rows={talks} rooms={stats.rooms} limit={10} />
        </div>

        <div>
          <h3 className="mb-1 text-xs font-bold uppercase tracking-[0.2em] text-emerald-400">
            Top workshops
          </h3>
          <Note text={event.talkNotes.workshops} />
          <Board rows={workshops} rooms={stats.rooms} limit={8} />
        </div>

        <div>
          <h3 className="mb-1 text-xs font-bold uppercase tracking-[0.2em] text-emerald-400">
            Villages
          </h3>
          <Note text={event.talkNotes.villages} />
          <Board rows={villages} rooms={stats.rooms} limit={6} />
        </div>
      </div>

      <p className="mt-6 text-[11px] text-emerald-700">
        {ARCHIVE ? "Counted" : "Rebuilt every 10 minutes"} from the raw logs. Room names link into the
        hunt so you can check our arithmetic against the packets.
      </p>
    </section>
  );
}
