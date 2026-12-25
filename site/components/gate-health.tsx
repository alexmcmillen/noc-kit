import { fmtBytes, venueTime } from "../lib/format";
import { useTelemetry } from "../lib/telemetry";


type Device = {
  sampled_at: string | null;
  cpu_pct: number;
  mem_pct: number;
  sessions: number;
  peak_sessions: number;
  peak_cpu_pct: number;
  uptime_seconds: number;
  uptime_human: string;
  wan_tx_bytes: number;
  wan_rx_bytes: number;
  peak_mbps: number;
  samples: number;
};

type Telemetry = { conference_final?: boolean; device?: Device };

function Meter({ pct, label }: { pct: number; label: string }) {
  const color = pct < 70 ? "#34d399" : pct < 90 ? "#fbbf24" : "#ef4444";
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[10px] uppercase tracking-widest text-emerald-500">
          {label}
        </span>
        <span className="text-sm font-bold tabular-nums text-emerald-200">
          {pct}%
        </span>
      </div>
      <div
        className="h-2 w-full bg-emerald-950"
        role="img"
        aria-label={`${label} at ${pct} percent`}
      >
        <div
          className="h-full"
          style={{
            width: `${Math.min(100, pct)}%`,
            background: color,
            boxShadow: `0 0 6px ${color}88`,
          }}
        />
      </div>
    </div>
  );
}

export default function GateHealth() {
  const { data } = useTelemetry<Telemetry>();

  const d = data?.device;
  const final = Boolean(data?.conference_final);
  // Live mode: the section hides itself entirely (header included) until data
  // exists AND is fresh, because a stale vitals panel reads as a live one and
  // misleads. Archive mode: the frozen final sample is the point, so it shows
  // with archival framing instead of an age check.
  const ageMin =
    d?.sampled_at != null
      ? Math.floor((Date.now() - Date.parse(d.sampled_at)) / 60000)
      : null;
  if (!d || d.samples === 0 || ageMin === null) return null;
  if (!final && ageMin > 15) return null;
  const when = venueTime(Date.parse(d.sampled_at as string), {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <section className="border border-emerald-800/60 bg-black/40 p-5 md:p-6">
      <h2 className="mb-4 text-sm font-bold uppercase tracking-[0.25em] text-emerald-300">
        <span className="text-emerald-600">## </span>Gate Health
      </h2>
    <div className="space-y-5">
      <p className="text-[11px] uppercase tracking-[0.2em] text-emerald-700">
        {final
          ? "the FortiGate's own vitals, final self-report before teardown"
          : "the FortiGate's own vitals, self-reported every 5 minutes"}
      </p>
      {!final && (
        <p className="text-xs tabular-nums text-emerald-600">
          sampled {when} ({ageMin} min ago)
        </p>
      )}

      <div className="grid gap-5 md:grid-cols-2">
        <Meter pct={d.cpu_pct} label={`CPU (peak ${d.peak_cpu_pct}%)`} />
        <Meter pct={d.mem_pct} label="Memory" />
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          [d.sessions.toLocaleString("en-US"), final ? "sessions at teardown" : "sessions now"],
          [d.peak_sessions.toLocaleString("en-US"), "peak sessions"],
          [d.uptime_human, final ? "final gate uptime" : "gate uptime"],
          [`${d.peak_mbps.toFixed(0)} Mbps`, "peak uplink rate"],
        ].map(([v, l]) => (
          <div
            key={l}
            className="border border-emerald-800/60 bg-emerald-950/30 p-3 text-center"
          >
            <div className="text-lg font-bold tabular-nums text-emerald-200">
              {v}
            </div>
            <div className="mt-1 text-[10px] uppercase tracking-widest text-emerald-500">
              {l}
            </div>
          </div>
        ))}
      </div>

      <p className="text-xs tabular-nums text-emerald-500">
        wan1 counters since boot: ↓ {fmtBytes(d.wan_rx_bytes)} / ↑{" "}
        {fmtBytes(d.wan_tx_bytes)}
      </p>
    </div>
    </section>
  );
}
