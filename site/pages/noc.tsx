import { useEffect, useState } from "react";
import { event } from "../../event/config";
import { extras } from "../../event/extras";
import { ALL, TOTAL_POINTS } from "../../lib/challenges";
import { venueDate } from "../../lib/time";
import FortigateTelemetry from "../components/fortigate-telemetry";
import GateHealth from "../components/gate-health";
import { readProgress } from "../components/hunt-challenges";
import LiveStats from "../components/live-stats";
import NetworkStatistics from "../components/network-statistics";
import RichText from "../components/rich-text";
import ScheduleLeaderboard from "../components/schedule-leaderboard";
import WallOfShame from "../components/wall-of-shame";
import WirelessAirspace from "../components/wireless-airspace";
import { eventDates, fmtBytes, fmtLead, venueTime } from "../lib/format";
import { ARCHIVE } from "../lib/mode";
import { useTelemetry } from "../lib/telemetry";

const STARTS = Date.parse(event.startsAt);
const ENDS = Date.parse(event.endsAt);
const DAY_MS = 86_400_000;
/** Which day of the conference it is at the venue, counted from 1. */
const dayNumber = (ts: number) =>
  Math.round((Date.parse(venueDate(ts)) - Date.parse(venueDate(STARTS))) / DAY_MS) + 1;
const DAYS = dayNumber(ENDS);

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

type DayRow = {
  day: string;
  clients: number;
  joined: number;
  events: number;
  rogues: number;
  peak_attendance: number;
  down_bytes: number;
  up_bytes: number;
};

/** The daybook: the conference's story one UTC day per row. */
function Daybook() {
  const rows: DayRow[] = useTelemetry().data?.daybook ?? [];
  if (rows.length === 0) return null;
  return (
    <div>
      <p className="mb-2 text-xs text-emerald-500">
        The conference, one day per row, straight from the dataset. Days are
        UTC, so late-night packets bleed into the next row; the night owls
        know who they are.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs tabular-nums">
          <thead>
            <tr className="text-[10px] uppercase tracking-widest text-emerald-600">
              <th className="pr-3 font-normal">day</th>
              <th className="pr-3 text-right font-normal">devices</th>
              <th className="pr-3 text-right font-normal">joined wifi</th>
              <th className="pr-3 text-right font-normal">peak on-net</th>
              <th className="pr-3 text-right font-normal">downloaded</th>
              <th className="pr-3 text-right font-normal">uploaded</th>
              <th className="pr-3 text-right font-normal">rogue bssids</th>
              <th className="text-right font-normal">log events</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.day} className="border-t border-emerald-900/40">
                <td className="py-1 pr-3">
                  <span className="text-emerald-200">
                    {event.dayLabels[r.day] ?? r.day}
                  </span>{" "}
                  <span className="text-emerald-700">{r.day.slice(5)}</span>
                </td>
                <td className="pr-3 text-right text-emerald-300">
                  {r.clients.toLocaleString("en-US")}
                </td>
                <td className="pr-3 text-right text-emerald-400">
                  {r.joined.toLocaleString("en-US")}
                </td>
                <td className="pr-3 text-right text-emerald-300">
                  {r.peak_attendance.toLocaleString("en-US")}
                </td>
                <td className="pr-3 text-right text-emerald-400">
                  {fmtBytes(r.down_bytes)}
                </td>
                <td className="pr-3 text-right text-emerald-400">
                  {fmtBytes(r.up_bytes)}
                </td>
                <td className="pr-3 text-right text-emerald-500">
                  {r.rogues.toLocaleString("en-US")}
                </td>
                <td className="text-right text-emerald-500">
                  {r.events.toLocaleString("en-US")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Live scavenger-hunt promo + leaderboard for the header. */
function HuntPromo() {
  const [top, setTop] = useState<
    Array<{ handle: string; points: number; solved: number }>
  >([]);
  const [players, setPlayers] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [progress, setProgress] = useState({ solved: 0, points: 0, unclaimed: 0 });
  const [pull, setPull] = useState<{
    downloads: number;
    download_bytes: number;
    hunt_queries: number;
    hunt_bytes: number;
  } | null>(null);
  useEffect(() => {
    const load = () => {
      fetch("/api/hunt/leaderboard", { headers: { Accept: "application/json" } })
        .then((r) => r.json())
        .then((d) => {
          setTop(d.top ?? []);
          setPlayers(d.players ?? 0);
        })
        .catch(() => {});
      fetch("/api/dataset-stats", { headers: { Accept: "application/json" } })
        .then((r) => r.json())
        .then(setPull)
        .catch(() => {});
    };
    load();
    setProgress(readProgress());
    const t = ARCHIVE ? undefined : setInterval(load, 5 * 60 * 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="mt-3 border border-amber-600/60 bg-amber-950/20 text-xs">
      {progress.unclaimed > 0 && (
        <a
          href="/hunt?play=1"
          className="block border-b border-amber-600/60 bg-amber-500/20 px-3 py-2 text-left text-amber-100 hover:bg-amber-500/30"
        >
          <span className="font-bold uppercase tracking-widest">
            ⚑ {progress.unclaimed} points unclaimed
          </span>{" "}
          <span className="text-amber-200/90">
            You have solved {progress.solved} challenge
            {progress.solved === 1 ? "" : "s"} in this browser and never put a
            name on them. The board cannot see you until you do.
          </span>{" "}
          <span className="font-bold">→ claim them</span>
        </a>
      )}
      <a
        href="/hunt?play=1"
        className="block px-3 py-2 text-amber-200 hover:bg-amber-950/40"
      >
        <span className="font-bold uppercase tracking-widest">
          🏴 Log scavenger hunt
        </span>{" "}
        <span className="text-amber-400/90">
          {event.copy?.hunt ??
            `${ALL.length} questions, ${TOTAL_POINTS} points, and every answer is in the raw logs.`}
        </span>{" "}
        <span className="font-bold text-amber-200">→ play</span>
      </a>
      <div className="border-t border-amber-800/40 px-3 py-2 text-left">
        <p className="mb-1 text-[10px] uppercase tracking-widest text-amber-600">
          leaderboard{players > 0 && ` · ${players} hunters`} · points
        </p>
        {top.length === 0 ? (
          <p className="text-amber-700">
            Board is empty. First name up is free real estate.
          </p>
        ) : (
          <ol className="grid gap-x-10 tabular-nums sm:grid-cols-2">
            {(showAll ? top : top.slice(0, 10)).map((l) => {
              const rank = top.filter((o) => o.points > l.points).length + 1;
              const tied = top.filter((o) => o.points === l.points).length > 1;
              return (
                <li key={l.handle} className="flex items-baseline gap-2">
                  <span className="w-6 shrink-0 text-right text-amber-700">
                    {rank}
                    {tied ? "=" : ""}
                  </span>
                  <span className="flex-1 truncate text-amber-200">
                    {l.handle}
                  </span>
                  <span className="shrink-0 text-amber-400">{l.points}</span>
                </li>
              );
            })}
          </ol>
        )}
        {top.length > 10 && (
          <button
            onClick={() => setShowAll((v) => !v)}
            className="mt-2 text-[10px] uppercase tracking-widest text-amber-600 hover:text-amber-400"
          >
            {showAll ? "· show top 10" : `· show all ${top.length} hunters`}
          </button>
        )}
      </div>
      {pull && pull.downloads > 0 && (
        <div className="border-t border-amber-800/40 px-3 py-2 text-[11px] text-amber-500">
          <span className="uppercase tracking-widest text-amber-600">
            dataset pulled
          </span>{" "}
          <span className="font-bold text-amber-200">
            {fmtBytes(pull.download_bytes + pull.hunt_bytes)}
          </span>{" "}
          served to hunters: {pull.downloads.toLocaleString()} raw log download
          {pull.downloads === 1 ? "" : "s"},{" "}
          {pull.hunt_queries.toLocaleString()} hunt quer
          {pull.hunt_queries === 1 ? "y" : "ies"}.{" "}
          <a
            href="/dataset"
            className="underline decoration-dotted hover:text-amber-300"
          >
            take your copy
          </a>
        </div>
      )}
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return (
    <section id={id} className="scroll-mt-6 border border-emerald-800/60 bg-black/40 p-5 md:p-6">
      <h2 className="mb-4 text-sm font-bold uppercase tracking-[0.25em] text-emerald-300">
        <span className="text-emerald-600">## </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="border border-emerald-800/60 bg-emerald-950/30 p-4 text-center">
      <div className="text-2xl font-bold text-emerald-200 md:text-3xl">
        {value}
      </div>
      <div className="mt-1 text-[11px] uppercase tracking-widest text-emerald-500">
        {label}
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-b border-emerald-900/50 py-2 last:border-b-0 sm:flex-row sm:items-baseline">
      <span className="w-56 shrink-0 text-emerald-500">{k}</span>
      <span className="text-emerald-100">{v}</span>
    </div>
  );
}

const Num = ({ children }: { children: React.ReactNode }) => (
  <span className="font-bold text-emerald-300">{children}</span>
);

/** What the network is doing now, or what it did once it is over. */
function Banner() {
  const now = useNow();
  const { data: t } = useTelemetry();
  const since = Date.parse(t?.totals?.network_live_since ?? "");
  const last = Date.parse(t?.totals?.last_event ?? "");
  const n = (v: number | undefined) => (v ?? 0).toLocaleString("en-US");
  const over = Boolean(t?.conference_final) || now > ENDS;
  const glow = "font-bold text-emerald-300 [text-shadow:0_0_10px_rgba(52,211,153,0.6)]";

  if (over) {
    const hours = Math.floor((last - since) / 3_600_000);
    const minutes = Math.floor((last - since) / 60_000) % 60;
    return (
      <>
        <p className={`text-lg uppercase ${glow}`}>⚑ {event.name} is a wrap</p>
        {t?.conference_final && (
          <p className="mt-1 text-xs tabular-nums text-emerald-500">
            <Num>{n(t.totals.clients_total)}</Num> devices served &middot;{" "}
            <Num>{n(t.daybook_peak_attendance)}</Num> on-net at the peak &middot;{" "}
            <Num>{fmtBytes(t.daybook_total_bytes)}</Num> moved ({fmtBytes(t.traffic.rcvd_bytes)} down /{" "}
            {fmtBytes(t.traffic.sent_bytes)} up) &middot;{" "}
            <Num>{n(t.totals.events_alltime)}</Num> log events &middot; {hours}h {minutes}m from
            first light to last packet
          </p>
        )}
        <p className="mt-2 text-xs text-emerald-600">
          <RichText
            className="text-amber-400"
            text={
              event.copy?.wrap ??
              "The network is packed. The logs stay: the [hunt](/hunt) and the [dataset](/dataset) are staying up."
            }
          />
        </p>
      </>
    );
  }
  const h = t?.last_hour;
  const up = Number.isFinite(since) ? fmtLead(now - since) : null;
  if (now < STARTS) {
    const doors = `Doors open ${venueTime(STARTS, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}.`;
    return (
      <>
        <p className={`text-2xl md:text-3xl ${glow}`}>{up ? "● NETWORK IS LIVE" : "○ BUILDING"}</p>
        <p className="mt-1 text-xs text-emerald-600">
          {up && `Up ${fmtLead(STARTS - since)} ahead of doors. `}
          {doors}
        </p>
      </>
    );
  }
  return (
    <>
      <p className={`text-lg ${glow}`}>
        {h?.online === false
          ? "● FEED OFFLINE"
          : `● DAY ${Math.min(DAYS, dayNumber(now))} OF ${DAYS}. Push more bandwidth.`}
      </p>
      <p className="mt-1 text-xs tabular-nums text-emerald-500">
        {h && (
          <>
            <Num>{n(h.clients_now_15m)}</Num> devices on now &middot; ↓
            {(h.now_down_mbps ?? 0).toFixed(1)} / ↑{(h.now_up_mbps ?? 0).toFixed(1)} Mbps &middot;{" "}
            <Num>{n(t.totals?.clients_total)}</Num> devices served &middot;{" "}
          </>
        )}
        {up ? `powered on ${up} ago` : "warming up"}
      </p>
    </>
  );
}

const BUTTON =
  "mt-4 inline-block border border-emerald-600 bg-emerald-950/40 px-4 py-2 text-xs uppercase tracking-widest text-emerald-200 hover:border-emerald-400 hover:text-emerald-100";

export default function Noc() {
  const jump: Array<[string, string]> = [
    ["#network-status", "Status"],
    ["#wall-of-shame-hall-of-fame", "Wall"],
    ["#the-daybook", "Daybook"],
    ["#wireless-airspace", "Airspace"],
    ["#network-statistics", "Stats"],
    ["#firewall-telemetry", "Telemetry"],
    ["#the-build", "Build"],
    ["#faq", "FAQ"],
  ];
  const pages: Array<[string, string]> = [
    ["/hunt", "Hunt"],
    ...extras.pages.map((p): [string, string] => [p.path, p.label]),
    ...(event.privacy.tracker ? ([["/track", "Track"]] as Array<[string, string]>) : []),
    ["/dataset", "Dataset ⬇"],
    ["/api", "API"],
  ];
  return (
    <main className="min-h-screen bg-[#050a06] font-mono text-emerald-100 selection:bg-emerald-400 selection:text-black">
      <div className="pointer-events-none fixed inset-0 bg-[repeating-linear-gradient(0deg,rgba(0,0,0,0.25)_0px,rgba(0,0,0,0.25)_1px,transparent_1px,transparent_3px)]" />
      <div className="relative mx-auto max-w-4xl px-4 py-10 md:px-6 md:py-14">
        <header className="mb-8 text-center">
          <pre
            aria-hidden
            className="mx-auto inline-block max-w-full overflow-x-auto text-left text-[8px] leading-tight text-emerald-400 [text-shadow:0_0_8px_rgba(52,211,153,0.6)] sm:text-[11px] md:text-sm"
          >
            {event.banner}
          </pre>
          <h1 className="mt-2 text-sm uppercase tracking-[0.35em] text-emerald-300">
            <span className="sr-only">{event.name} </span>Network Operations Center
          </h1>
          <p className="mt-3 text-xs text-emerald-500 md:text-sm">
            {event.name} &middot; {eventDates()} &middot; {event.venue}
          </p>
          <p className="mt-1 text-xs text-emerald-700">
            <a
              href={event.homeUrl}
              className="underline decoration-emerald-800 underline-offset-4 hover:text-emerald-400"
            >
              {new URL(event.homeUrl).host.replace(/^www\./, "")}
            </a>
            {event.tagline && <> &middot; {event.tagline}</>}
          </p>
          <p className="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs">
            <a
              href="/hunt"
              className="border border-emerald-700 px-3 py-1 uppercase tracking-widest text-emerald-300 hover:border-emerald-400 hover:text-emerald-100"
            >
              🔎 Hunt the raw logs
            </a>
          </p>
          <HuntPromo />
        </header>

        <nav className="mb-6 flex flex-wrap gap-x-3 gap-y-1 text-[11px] uppercase tracking-widest text-emerald-600">
          <span className="text-emerald-800">jump:</span>
          {jump.map(([href, label]) => (
            <a key={href} href={href} className="hover:text-emerald-300">
              {label}
            </a>
          ))}
          {pages.map(([href, label]) => (
            <a key={href} href={href} className="text-amber-500/80 hover:text-amber-300">
              {label}
            </a>
          ))}
        </nav>

        <div className="mb-8 border border-emerald-500/70 bg-emerald-950/40 p-4 text-center">
          <Banner />
        </div>

        <div className="space-y-8">
          {extras.sections.map((s) => (
            <Section key={s.title} title={s.title}>
              {s.body}
            </Section>
          ))}

          <Section title="Network Status">
            <LiveStats />
          </Section>

          <ScheduleLeaderboard />

          {event.privacy.tracker && (
            <Section title="Movement Tracker">
              <p className="text-sm leading-relaxed text-emerald-400">
                {event.copy?.tracker ??
                  "The access points see roughly where every device is. Pick one device by inside IP, name or MAC and watch it walk the building. Every conference network keeps this data. This one shows it."}
              </p>
              <a href="/track" className={BUTTON}>
                → open the movement tracker
              </a>
            </Section>
          )}

          <WallOfShame wrap={(body) => <Section title="Wall of Shame / Hall of Fame">{body}</Section>} />

          <Section title="The Daybook">
            <Daybook />
          </Section>

          <Section title="Wireless & Airspace">
            <WirelessAirspace />
          </Section>

          <Section title="Network Statistics">
            <NetworkStatistics />
          </Section>

          <GateHealth />

          <Section title="Firewall Telemetry">
            <p className="mb-4 text-sm leading-relaxed text-emerald-400">
              {event.copy?.telemetry ?? "Real numbers, straight from the firewall's own log."}
            </p>
            <FortigateTelemetry />
          </Section>

          <Section title="The Build">
            <div className="text-sm">
              {event.build.map(([k, v]) => (
                <Row key={k} k={k} v={v} />
              ))}
            </div>
          </Section>

          <Section title="Topology">
            <pre className="overflow-x-auto text-[10px] leading-snug text-emerald-300 md:text-xs">
              {event.topology}
            </pre>
          </Section>

          <Section title="By the Numbers">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              {event.numbers.map((s) => (
                <Stat key={s.label} {...s} />
              ))}
            </div>
          </Section>

          <Section title="FAQ">
            <dl className="space-y-4 text-sm leading-relaxed">
              {event.faq.map(([q, a]) => (
                <div key={q}>
                  <dt className="font-bold text-emerald-200">
                    <span className="text-emerald-600">&gt; </span>
                    {q}
                  </dt>
                  <dd className="mt-1 pl-4 text-emerald-400">
                    <RichText text={a} />
                  </dd>
                </div>
              ))}
            </dl>
          </Section>

          {event.sponsors.length > 0 && (
            <Section title="Sponsors">
              <div className="grid gap-4 sm:grid-cols-3">
                {event.sponsors.map((s) => (
                  <a
                    key={s.name}
                    href={s.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex flex-col items-center justify-center gap-3 border border-emerald-800/60 bg-black/40 p-5 text-center transition-colors hover:border-emerald-500/70 hover:bg-emerald-950/30"
                  >
                    {s.logo ? (
                      <img
                        src={s.logo}
                        alt={s.name}
                        style={{ height: s.logoHeight ?? 28 }}
                        className="w-auto object-contain opacity-90"
                      />
                    ) : (
                      <span className="font-bold text-emerald-200">{s.name}</span>
                    )}
                    <span className="text-xs leading-relaxed text-emerald-500">{s.role}</span>
                  </a>
                ))}
              </div>
            </Section>
          )}

          {event.thanks.length > 0 && (
            <Section title="Special Thanks">
              <ul className="space-y-2 text-sm text-emerald-300">
                {event.thanks.map((t) => (
                  <li key={t}>
                    <span className="text-emerald-600">* </span>
                    <RichText text={t} />
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>

        <footer className="mt-10 border-t border-emerald-900/60 pt-6 text-center text-xs text-emerald-700">
          <p>
            {event.name} NOC &middot;{" "}
            <a
              href={event.homeUrl}
              className="underline decoration-emerald-900 underline-offset-4 hover:text-emerald-400"
            >
              {new URL(event.homeUrl).host.replace(/^www\./, "")}
            </a>
          </p>
          <p className="mt-2"><RichText text={event.footer} /></p>
        </footer>
      </div>
    </main>
  );
}
