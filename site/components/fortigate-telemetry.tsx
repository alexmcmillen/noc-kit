import HuntLink from "./hunt-link";
import { fmtBytes } from "../lib/format";
import { useTelemetry } from "../lib/telemetry";


type Telemetry = {
  generated_at: string;
  window_hours: number;
  conference_final?: boolean;
  device?: { peak_sessions?: number };
  totals: {
    events: number;
    events_alltime?: number;
    events_last_hour: number;
    devices: string[];
    first_event: string | null;
    last_event: string | null;
  };
  traffic: {
    accepts: number;
    denies: number;
    sent_bytes: number;
    rcvd_bytes: number;
    top_sources: Array<[string, number]>;
    top_dst_ports: Array<[string, number]>;
    top_apps: Array<[string, number]>;
  };
  events: {
    by_type: Array<[string, number]>;
    by_level: Array<[string, number]>;
    wifi: Array<[string, number]>;
    auth_failures: number;
    admin_system_events: number;
  };
};

type Pending = { status: "pending"; message: string };

function isPending(t: Telemetry | Pending): t is Pending {
  return (t as Pending).status === "pending";
}

function fmtCount(n: number): string {
  return n.toLocaleString("en-US");
}

function CountBars({
  rows,
  labelWidth = "w-40",
  hunt,
}: {
  rows: Array<[string, number]>;
  labelWidth?: string;
  hunt?: (name: string) => string;
}) {
  if (rows.length === 0)
    return <p className="text-xs text-emerald-700">nothing yet</p>;
  const max = Math.max(...rows.map(([, v]) => v));
  return (
    <div className="space-y-1.5 text-xs">
      {rows.map(([name, count]) => (
        <div key={name} className="flex items-center gap-2">
          <span className={`${labelWidth} shrink-0 truncate text-emerald-400`}>
            {hunt ? <HuntLink q={hunt(name)}>{name}</HuntLink> : name}
          </span>
          <div className="h-3 flex-1 bg-emerald-950/40">
            <div
              className="h-full bg-emerald-400/80"
              style={{ width: `${(count / max) * 100}%` }}
            />
          </div>
          <span className="w-16 text-right tabular-nums text-emerald-200">
            {fmtCount(count)}
          </span>
        </div>
      ))}
    </div>
  );
}

export default function FortigateTelemetry() {
  const { data, error } = useTelemetry<Telemetry | Pending>();

  if (error && !data) {
    return (
      <p className="text-sm text-emerald-600">
        Telemetry feed unreachable. The FortiGate is probably fine. Probably.
      </p>
    );
  }
  if (!data) {
    return (
      <p className="animate-pulse text-sm text-emerald-600">
        ▮ loading the Gibson…
      </p>
    );
  }
  if (isPending(data)) {
    return (
      <p className="border border-emerald-800/60 bg-emerald-950/30 p-3 text-sm text-emerald-400">
        Syslog receiver is up. No FortiOS logs have arrived yet; stats appear
        within an hour of the first forwarded log.
      </p>
    );
  }

  const denyPct =
    data.traffic.accepts + data.traffic.denies > 0
      ? Math.round(
          (data.traffic.denies /
            (data.traffic.accepts + data.traffic.denies)) *
            100,
        )
      : 0;

  const final = Boolean(data.conference_final);
  const tiles: Array<[string, string, string?]> = final
    ? [
        [
          fmtCount(data.totals.events_alltime ?? data.totals.events),
          "log events, full conference",
        ],
        [
          fmtCount(data.device?.peak_sessions ?? 0),
          "peak concurrent sessions",
        ],
        [`${denyPct}%`, "sessions denied", 'action="deny"'],
        [
          fmtBytes(data.traffic.sent_bytes + data.traffic.rcvd_bytes),
          "bytes accounted",
        ],
      ]
    : [
        [fmtCount(data.totals.events), `events, last ${data.window_hours}h`],
        [fmtCount(data.totals.events_last_hour), "events, last hour"],
        [`${denyPct}%`, "sessions denied", 'action="deny"'],
        [
          fmtBytes(data.traffic.sent_bytes + data.traffic.rcvd_bytes),
          "bytes accounted",
        ],
      ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map(([v, l, q]) => (
          <div
            key={l}
            className="border border-emerald-800/60 bg-emerald-950/30 p-3 text-center"
          >
            <div className="text-xl font-bold tabular-nums text-emerald-200">
              {q ? <HuntLink q={q}>{v}</HuntLink> : v}
            </div>
            <div className="mt-1 text-[10px] uppercase tracking-widest text-emerald-500">
              {l}
            </div>
          </div>
        ))}
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
            Log volume by type
          </h3>
          <CountBars rows={data.events.by_type} labelWidth="w-44" hunt={(n) => `subtype="${n.split("/")[1] ?? n}"`} />
        </div>
        <div>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
            Top destination ports
          </h3>
          <CountBars rows={data.traffic.top_dst_ports} labelWidth="w-24" hunt={(n) => `dstport=${n} `} />
        </div>
        <div>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
            Wireless events
          </h3>
          <CountBars rows={data.events.wifi} labelWidth="w-44" hunt={(n) => `"${n}"`} />
          <p className="mt-3 text-xs text-emerald-600">
            Auth failures:{" "}
            <span className="tabular-nums text-emerald-300">
              {data.events.auth_failures > 0 ? (
                <HuntLink q={'status="failed"'}>
                  {fmtCount(data.events.auth_failures)}
                </HuntLink>
              ) : (
                fmtCount(data.events.auth_failures)
              )}
            </span>
            {"  "}| Admin/system events:{" "}
            <span className="tabular-nums text-emerald-300">
              {fmtCount(data.events.admin_system_events)}
            </span>
          </p>
        </div>
      </div>

      <p className="text-right text-[10px] uppercase tracking-widest text-emerald-700">
        {data.totals.devices.length > 0 && (
          <>feeding: {data.totals.devices.join(", ")} | </>
        )}
        {final
          ? `frozen ${new Date(data.generated_at).toLocaleString()} | final conference totals`
          : `updated ${new Date(data.generated_at).toLocaleString()} | refreshes every 15 min`}
      </p>
    </div>
  );
}
