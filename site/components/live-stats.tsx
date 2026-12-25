import { useState } from "react";
import HuntLink from "./hunt-link";
import { useTelemetry } from "../lib/telemetry";

import { event } from "../../event/config";
import { venueOffsetMs, venueUtcLabel } from "../../lib/time";
import { fmtBytes, venueTime } from "../lib/format";

const LINK_MBPS = event.uplinkMbps;

type Talker = { name: string; ip: string; bytes: number };

type LastHour = {
  start: string;
  end: string;
  clients_now_15m?: number;
  bin_minutes: number;
  online?: boolean;
  mbps_bins: number[];
  avg_mbps: number;
  now_mbps?: number;
  now_down_mbps?: number;
  now_up_mbps?: number;
  down_mbps?: number;
  up_mbps?: number;
  total_bytes: number;
  sessions: number;
  denies: number;
  clients: number;
  wifi_clients: number;
  rogue_aps_detected: number;
  client_ip_detected: number;
  top_apps_bytes: Array<[string, number]>;
  top_talkers: Talker[];
};

type HistBin = [number, number, number, number?];
type History = {
  bin_minutes: number;
  since: string | null;
  bins: HistBin[];
};

type Totals = {
  clients_total?: number;
  wifi_clients_total?: number;
  network_live_since?: string | null;
};
type Traffic = {
  denies?: number;
  conference_bytes?: number;
  conference_sessions?: number;
};
type Telemetry = {
  generated_at: string;
  conference_final?: boolean;
  last_hour?: LastHour;
  history?: History;
  totals?: Totals;
  traffic?: Traffic;
  device?: { peak_mbps?: number };
  wireless?: { rogue_aps_unique_total?: number };
};
type Pending = { status: "pending"; message: string };

const SERIES = {
  down: { color: "#059669", label: "down" },
  up: { color: "#d97706", label: "up" },
};

const STATUS = {
  ok: { color: "#34d399", label: "NOMINAL" },
  busy: { color: "#fbbf24", label: "BUSY" },
  hot: { color: "#ef4444", label: "SATURATED" },
};

function statusFor(pct: number) {
  return pct < 0.7 ? STATUS.ok : pct < 0.9 ? STATUS.busy : STATUS.hot;
}

function GaugeBlocks({ pct, color }: { pct: number; color: string }) {
  const blocks = 36;
  const filled = Math.min(blocks, Math.max(pct > 0 ? 1 : 0, Math.round(pct * blocks)));
  return (
    <div
      className="flex gap-[3px]"
      role="img"
      aria-label={`Link utilization ${Math.round(pct * 100)} percent of 1 gigabit`}
    >
      {Array.from({ length: blocks }, (_, i) => (
        <div
          key={i}
          className="h-5 flex-1"
          style={{
            background: i < filled ? color : "rgba(16,185,129,0.12)",
            boxShadow: i < filled ? `0 0 6px ${color}66` : "none",
          }}
        />
      ))}
    </div>
  );
}

function Sparkline({ bins, binMinutes }: { bins: number[]; binMinutes: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const w = 720;
  const h = 120;
  const yMax = Math.max(1, Math.max(...bins) * 1.15);
  const pts = bins.map((v, i) => ({
    x: bins.length > 1 ? (i / (bins.length - 1)) * w : 0,
    y: h - (v / yMax) * h,
  }));
  const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const hi = hover !== null ? pts[hover] : null;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="mt-3 w-full cursor-crosshair"
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const i = Math.round(
          ((e.clientX - rect.left) / rect.width) * (bins.length - 1),
        );
        setHover(Math.max(0, Math.min(bins.length - 1, i)));
      }}
      onMouseLeave={() => setHover(null)}
    >
      <line x1="0" y1="0" x2={w} y2="0" stroke="rgba(16,185,129,0.25)" strokeDasharray="4 4" />
      <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="rgba(16,185,129,0.15)" strokeDasharray="4 4" />
      <polygon points={`0,${h} ${line} ${w},${h}`} fill="rgba(52,211,153,0.12)" />
      <polyline
        points={line}
        fill="none"
        stroke="#34d399"
        strokeWidth="2"
        style={{ filter: "drop-shadow(0 0 4px rgba(52,211,153,0.7))" }}
      />
      {hi && (
        <g>
          <line x1={hi.x} y1="0" x2={hi.x} y2={h} stroke="rgba(52,211,153,0.5)" />
          <circle cx={hi.x} cy={hi.y} r="4" fill="#050a06" stroke="#34d399" strokeWidth="2" />
          <text
            x={hi.x + (hi.x > w - 140 ? -8 : 8)}
            y={Math.max(14, hi.y - 8)}
            textAnchor={hi.x > w - 140 ? "end" : "start"}
            fill="#a7f3d0"
            fontSize="13"
            fontFamily="inherit"
          >
            {bins[hover!].toFixed(1)} Mbps avg
          </text>
        </g>
      )}
      <text x="4" y="12" fill="#059669" fontSize="10">
        {yMax.toFixed(0)} Mbps
      </text>
      <text x="4" y={h - 4} fill="#059669" fontSize="10">
        {binMinutes}-min bins
      </text>
    </svg>
  );
}

function fmtWhen(ts: number): string {
  return venueTime(ts, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function AttendanceChart({
  history,
  final = false,
}: {
  history: History;
  final?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const bins = history.bins.slice(0, -1).filter((b) => b.length > 3);
  if (bins.length < 2 || !bins.some((b) => (b[3] ?? 0) > 0)) return null;

  // Overlay one line per day at the venue, aligned by time of day,
  // so today's curve reads directly against yesterday's.
  const DAY_MS = 86_400_000;
  const byDay = new Map<number, Array<[number, number]>>();
  for (const b of bins) {
    const local = b[0] + venueOffsetMs(b[0]);
    const day = Math.floor(local / DAY_MS);
    const tod = local - day * DAY_MS;
    let arr = byDay.get(day);
    if (!arr) {
      arr = [];
      byDay.set(day, arr);
    }
    arr.push([tod, b[3] ?? 0]);
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  const today = days[days.length - 1];

  const w = 720;
  const h = 120;
  const padTop = 14;
  const xOf = (tod: number) => (tod / DAY_MS) * w;
  const yMax = Math.max(1, ...bins.map((b) => b[3] ?? 0)) * 1.1;
  const yOf = (c: number) => h - (c / yMax) * (h - padTop);

  const dayLabel = (day: number) =>
    new Date(day * DAY_MS).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short" });
  const peak = bins.reduce((a, b) => ((b[3] ?? 0) > (a[3] ?? 0) ? b : a));

  const todayArr = byDay.get(today) ?? [];
  const hi =
    hover !== null && todayArr.length > 0
      ? todayArr[Math.max(0, Math.min(todayArr.length - 1, hover))]
      : null;

  return (
    <div className="mt-5">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
          Attendance, day over day
        </h3>
        <span className="text-[11px] tabular-nums text-emerald-400">
          peak {peak[3]} devices {fmtWhen(peak[0])}
        </span>
      </div>
      <div className="mb-1 flex flex-wrap gap-3 text-[11px] text-emerald-400">
        {days.map((d, i) => (
          <span key={d} className="flex items-center gap-1.5">
            <span
              className="inline-block h-[3px] w-4"
              style={{
                background: d === today ? SERIES.down.color : "#065f46",
                opacity: d === today ? 1 : 0.4 + 0.3 * (i / Math.max(1, days.length - 1)),
              }}
            />
            {dayLabel(d)}
            {d === today && (final ? " (final day)" : " (today)")}
          </span>
        ))}
      </div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full cursor-crosshair"
        role="img"
        aria-label="Unique devices per 15 minutes, one line per conference day, venue time"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const i = Math.round(
            ((e.clientX - rect.left) / rect.width) * (todayArr.length - 1),
          );
          setHover(i);
        }}
        onMouseLeave={() => setHover(null)}
      >
        <line x1="0" y1={padTop} x2={w} y2={padTop} stroke="rgba(16,185,129,0.25)" strokeDasharray="4 4" />
        {[6, 12, 18].map((hr) => (
          <g key={hr}>
            <line
              x1={(hr / 24) * w}
              y1={padTop}
              x2={(hr / 24) * w}
              y2={h}
              stroke="rgba(16,185,129,0.15)"
              strokeDasharray="2 4"
            />
            <text x={(hr / 24) * w + 3} y={h - 3} fill="#065f46" fontSize="9">
              {hr === 12 ? "noon" : hr < 12 ? `${hr}am` : `${hr - 12}pm`}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const pts = (byDay.get(d) ?? [])
            .sort((a, b) => a[0] - b[0])
            .map(([tod, c]) => `${xOf(tod).toFixed(1)},${yOf(c).toFixed(1)}`)
            .join(" ");
          const isToday = d === today;
          return (
            <polyline
              key={d}
              points={pts}
              fill="none"
              stroke={isToday ? SERIES.down.color : "#065f46"}
              strokeWidth={isToday ? 2.5 : 1.5}
              opacity={isToday ? 1 : 0.4 + 0.3 * (i / Math.max(1, days.length - 1))}
              style={
                isToday
                  ? { filter: "drop-shadow(0 0 3px rgba(5,150,105,0.6))" }
                  : undefined
              }
            />
          );
        })}
        {hi && (
          <g>
            <line x1={xOf(hi[0])} y1={padTop} x2={xOf(hi[0])} y2={h} stroke="rgba(52,211,153,0.5)" />
            <circle cx={xOf(hi[0])} cy={yOf(hi[1])} r="3.5" fill="#050a06" stroke={SERIES.down.color} strokeWidth="2" />
            <text
              x={xOf(hi[0]) + (xOf(hi[0]) > w - 150 ? -8 : 8)}
              y={padTop + 14}
              textAnchor={xOf(hi[0]) > w - 150 ? "end" : "start"}
              fill="#a7f3d0"
              fontSize="12"
              fontFamily="inherit"
            >
              {`${Math.floor(hi[0] / 3_600_000)}:${String(
                Math.floor((hi[0] % 3_600_000) / 60_000),
              ).padStart(2, "0")} · ${hi[1]} devices ${final ? "on the final day" : "today"}`}
            </text>
          </g>
        )}
        <text x="4" y="12" fill="#059669" fontSize="10">
          {Math.round(yMax)} devices
        </text>
      </svg>
      <p className="mt-1 text-[11px] text-emerald-600">
        Unique devices per 15 minutes, one line per day, venue time ({venueUtcLabel()}).
        {final
          ? " The final day glows; earlier days fade. Flat zeros are ingest outages, not empty hallways."
          : " Today glows; history fades. Flat zeros are ingest outages, not empty hallways."}
      </p>
    </div>
  );
}

function HistoryChart({ history }: { history: History }) {
  const [hover, setHover] = useState<number | null>(null);
  // the newest bin is still filling; charting it would fake a traffic dip
  const bins = history.bins.slice(0, -1);
  if (bins.length < 2) return null;

  const w = 720;
  const h = 160;
  const padTop = 16;
  const binSecs = history.bin_minutes * 60;
  const toMbps = (bytes: number) => (bytes * 8) / binSecs / 1e6;
  const x0 = bins[0][0];
  const x1 = bins[bins.length - 1][0];
  const xOf = (ts: number) => ((ts - x0) / Math.max(1, x1 - x0)) * w;
  const yMax = Math.max(1, ...bins.map(([, s, r]) => Math.max(toMbps(r), toMbps(s)))) * 1.1;
  const yOf = (mbps: number) => h - (mbps / yMax) * (h - padTop);

  const path = (pick: (b: HistBin) => number) =>
    bins
      .map((b) => `${xOf(b[0]).toFixed(1)},${yOf(toMbps(pick(b))).toFixed(1)}`)
      .join(" ");
  const downLine = path((b) => b[2]);
  const upLine = path((b) => b[1]);

  // vertical tick at each local midnight
  const dayTicks: Array<{ x: number; label: string }> = [];
  const d = new Date(x0);
  d.setHours(24, 0, 0, 0);
  for (let t = d.getTime(); t < x1; t += 24 * 60 * 60 * 1000) {
    dayTicks.push({
      x: xOf(t),
      label: venueTime(t, { weekday: "short" }),
    });
  }

  const hi = hover !== null ? bins[hover] : null;

  return (
    <div className="mt-6">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
          Since power-on
        </h3>
        <span className="flex items-center gap-4 text-[11px] text-emerald-400">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-[3px] w-4" style={{ background: SERIES.down.color }} />
            {SERIES.down.label}
          </span>
          <span className="flex items-center gap-1.5">
            <svg width="16" height="3" aria-hidden="true">
              <line x1="0" y1="1.5" x2="16" y2="1.5" stroke={SERIES.up.color} strokeWidth="3" strokeDasharray="4 3" />
            </svg>
            {SERIES.up.label}
          </span>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="w-full cursor-crosshair"
        role="img"
        aria-label="Throughput in Mbps since the network came online"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const i = Math.round(
            ((e.clientX - rect.left) / rect.width) * (bins.length - 1),
          );
          setHover(Math.max(0, Math.min(bins.length - 1, i)));
        }}
        onMouseLeave={() => setHover(null)}
      >
        <line x1="0" y1={padTop} x2={w} y2={padTop} stroke="rgba(16,185,129,0.25)" strokeDasharray="4 4" />
        <line x1="0" y1={(h + padTop) / 2} x2={w} y2={(h + padTop) / 2} stroke="rgba(16,185,129,0.15)" strokeDasharray="4 4" />
        {dayTicks.map((t) => (
          <g key={t.x}>
            <line x1={t.x} y1={padTop} x2={t.x} y2={h} stroke="rgba(16,185,129,0.2)" strokeDasharray="2 4" />
            <text x={t.x + 4} y={padTop + 10} fill="#059669" fontSize="10">
              {t.label}
            </text>
          </g>
        ))}
        <polygon
          points={`0,${h} ${downLine} ${w},${h}`}
          fill="rgba(5,150,105,0.12)"
        />
        <polyline
          points={downLine}
          fill="none"
          stroke={SERIES.down.color}
          strokeWidth="2"
          style={{ filter: "drop-shadow(0 0 3px rgba(5,150,105,0.6))" }}
        />
        <polyline
          points={upLine}
          fill="none"
          stroke={SERIES.up.color}
          strokeWidth="2"
          strokeDasharray="5 3"
        />
        {hi && (
          <g>
            <line x1={xOf(hi[0])} y1={padTop} x2={xOf(hi[0])} y2={h} stroke="rgba(52,211,153,0.5)" />
            <circle cx={xOf(hi[0])} cy={yOf(toMbps(hi[2]))} r="3.5" fill="#050a06" stroke={SERIES.down.color} strokeWidth="2" />
            <circle cx={xOf(hi[0])} cy={yOf(toMbps(hi[1]))} r="3.5" fill="#050a06" stroke={SERIES.up.color} strokeWidth="2" />
            <text
              x={xOf(hi[0]) + (xOf(hi[0]) > w - 190 ? -8 : 8)}
              y={padTop + 14}
              textAnchor={xOf(hi[0]) > w - 190 ? "end" : "start"}
              fill="#a7f3d0"
              fontSize="12"
              fontFamily="inherit"
            >
              {fmtWhen(hi[0])} ↓{toMbps(hi[2]).toFixed(1)} ↑{toMbps(hi[1]).toFixed(1)} Mbps
            </text>
          </g>
        )}
        <text x="4" y="12" fill="#059669" fontSize="10">
          {yMax.toFixed(0)} Mbps
        </text>
      </svg>
      <div className="mt-1 flex justify-between text-[10px] uppercase tracking-widest text-emerald-700">
        <span>{fmtWhen(x0)}</span>
        <span>{history.bin_minutes}-min bins</span>
        <span>{fmtWhen(x1)}</span>
      </div>
    </div>
  );
}

export default function LiveStats() {
  const { data, error } = useTelemetry<Telemetry | Pending>();

  if (error && !data)
    return (
      <p className="text-sm text-emerald-600">
        Telemetry feed unreachable. The Gibson remains theoretical.
      </p>
    );
  if (!data)
    return (
      <p className="animate-pulse text-sm text-emerald-600">
        ▮ loading the Gibson…
      </p>
    );

  const hour = (data as Telemetry).last_hour;
  if (!hour) {
    return (
      <p className="border border-amber-500/50 bg-amber-950/20 p-2 text-center text-[11px] uppercase tracking-[0.2em] text-amber-400">
        Waiting for the first syslog event from the core.
      </p>
    );
  }

  const tele = data as Telemetry;
  const final = Boolean(tele.conference_final);

  const nowMbps = hour.now_mbps ?? hour.avg_mbps;
  const pct = Math.min(1, nowMbps / LINK_MBPS);
  const status = statusFor(pct);
  const endLocal = venueTime(Date.parse(hour.end), {
    hour: "2-digit",
    minute: "2-digit",
  });

  const online = hour.online !== false;

  const finalTiles: Array<[string, string, string?]> = [
    [
      fmtBytes(tele.traffic?.conference_bytes ?? 0),
      "moved over the conference",
    ],
    [
      (tele.traffic?.conference_sessions ?? 0).toLocaleString("en-US"),
      "sessions logged",
      'subtype="forward"',
    ],
    [
      (tele.traffic?.denies ?? 0).toLocaleString("en-US"),
      "sessions denied",
      'action="deny"',
    ],
    [
      `${(tele.device?.peak_mbps ?? 0).toFixed(0)} Mbps`,
      "peak uplink rate",
    ],
  ];
  const liveTiles: Array<[string, string, string?]> = [
    [
      String(hour.clients),
      `clients last hour (${hour.wifi_clients} wifi)`,
      'action="client-ip-detected"',
    ],
    [
      hour.sessions.toLocaleString("en-US"),
      "sessions logged",
      'subtype="forward"',
    ],
    [String(hour.denies), "sessions denied", 'action="deny"'],
    [
      String(hour.rogue_aps_detected),
      "rogue AP detections",
      'logdesc="Rogue AP detected"',
    ],
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border border-emerald-800/60 bg-emerald-950/30 p-3 text-sm">
        {final ? (
          <>
            <span className="text-emerald-400">
              Conference archive:{" "}
              <span className="font-bold tracking-widest text-emerald-300">
                FINAL
              </span>
            </span>
            <span className="tabular-nums text-emerald-400">
              {fmtBytes(tele.traffic?.conference_bytes ?? 0)} moved across the
              whole conference
            </span>
          </>
        ) : (
          <>
            <span className="text-emerald-400">
              Core Network:{" "}
              <span
                className="font-bold tracking-widest"
                style={{ color: online ? "#34d399" : "#ef4444" }}
              >
                {online ? "ONLINE" : "OFFLINE"}
              </span>
            </span>
            <span className="tabular-nums text-emerald-400">
              {hour.clients_now_15m !== undefined && (
                <>
                  <span className="font-bold text-emerald-200">
                    {hour.clients_now_15m}
                  </span>{" "}
                  devices on now &middot;{" "}
                </>
              )}
              {fmtBytes(hour.total_bytes)} moved in the last hour
            </span>
          </>
        )}
      </div>

      <div>
        {!final && (
          <>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <span className="text-3xl font-bold tabular-nums text-emerald-200 [text-shadow:0_0_10px_rgba(52,211,153,0.5)]">
                  {nowMbps.toFixed(1)}
                </span>
                <span className="text-emerald-500"> / {LINK_MBPS} Mbps now</span>
                <span className="ml-3 text-sm tabular-nums text-emerald-400">
                  ↓ {(hour.now_down_mbps ?? 0).toFixed(2)} / ↑{" "}
                  {(hour.now_up_mbps ?? 0).toFixed(2)} · {hour.avg_mbps.toFixed(1)}{" "}
                  avg over the hour
                </span>
              </div>
              <span
                className="border px-2 py-0.5 text-[11px] font-bold tracking-widest"
                style={{ color: status.color, borderColor: `${status.color}88` }}
              >
                {status.label}
              </span>
            </div>
            <GaugeBlocks pct={pct} color={status.color} />
            <Sparkline bins={hour.mbps_bins} binMinutes={hour.bin_minutes} />
            <p className="mt-1 text-right text-[10px] uppercase tracking-widest text-emerald-700">
              prior 60 minutes ending {endLocal}
            </p>
          </>
        )}
        {tele.history && tele.history.bins.length > 2 && (
          <>
            <HistoryChart history={tele.history} />
            <AttendanceChart history={tele.history} final={final} />
          </>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {(final ? finalTiles : liveTiles).map(([v, l, q]) => (
          <div
            key={l}
            className="border border-emerald-800/60 bg-emerald-950/30 p-3 text-center"
          >
            <div className="text-xl font-bold tabular-nums text-emerald-200">
              {q && v !== "0" ? <HuntLink q={q}>{v}</HuntLink> : v}
            </div>
            <div className="mt-1 text-[10px] uppercase tracking-widest text-emerald-500">
              {l}
            </div>
          </div>
        ))}
      </div>

      {tele.totals?.clients_total ? (
        <p className="text-center text-[11px] text-emerald-600">
          {tele.totals.clients_total.toLocaleString("en-US")} unique devices{" "}
          {final ? "used" : "have used"} the network{" "}
          {final ? "over the conference" : "since power-on"} (
          {(tele.totals.wifi_clients_total ?? 0).toLocaleString("en-US")} on
          wifi).
        </p>
      ) : null}

      {hour.top_talkers.length > 0 && (
      <div>
        <h3 className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
          Top talkers{" "}
          <span className="font-normal normal-case tracking-normal text-emerald-600">
            (last 60 minutes)
          </span>
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[10px] uppercase tracking-widest text-emerald-600">
                <th className="py-1 pr-4 font-normal">client</th>
                <th className="py-1 pr-4 font-normal">ip address</th>
                <th className="py-1 font-normal">bytes</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {hour.top_talkers.map((t) => (
                <tr
                  key={`${t.name}-${t.ip}`}
                  className="border-t border-emerald-900/40"
                >
                  <td className="py-1.5 pr-4 text-emerald-200">
                    {t.name !== t.ip ? (
                      <HuntLink q={`hostname="${t.name}"`}>{t.name}</HuntLink>
                    ) : (
                      <span className="italic text-emerald-700">unknown</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-4 text-emerald-400">
                    <HuntLink q={`srcip=${t.ip} `}>{t.ip}</HuntLink>
                  </td>
                  <td className="py-1.5 text-emerald-500">{fmtBytes(t.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[11px] text-emerald-600">
          {event.copy?.talkers ?? "Raw data. See yourself on the board? Congrats, or condolences."}
        </p>
      </div>
      )}
    </div>
  );
}
