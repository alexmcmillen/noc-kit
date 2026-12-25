import HuntLink from "./hunt-link";
import { event } from "../../event/config";
import { useTelemetry } from "../lib/telemetry";


type Wireless = {
  client_bands: Array<[string, number]>;
  client_phys: Array<[string, number]>;
  clients_associated: number;
  clients_associated_total?: number;
  clients_joined_today?: number;
  clients_probing_only: number;
  clients_probing_only_total?: number;
  alltime_since?: string | null;
  ssid_clients: Array<[string, number]>;
  deauth_24h?: number;
  deauth_hour?: number;
  rogue_aps_unique: number;
  rogue_aps_unique_total?: number;
  rogue_bands: Array<[string, number]>;
  rogue_top_ssids: Array<[string, number]>;
  rogue_top_manufs: Array<[string, number]>;
  busiest_channels: Array<[string, number]>;
};

type ApRow = {
  sn: string;
  name?: string | null;
  clients_now: number;
  clients_24h: number;
  clients_today?: number;
  online?: boolean;
  clients_total?: number;
  active: boolean;
  hot: boolean;
};

type Aps = {
  capacity: number;
  seen_24h: number;
  online?: number;
  with_clients?: number;
  active: number;
  median_active_load: number;
  fleet: ApRow[];
};

type Hostnames = { unique_names_total: number; chosen: string[] };
type Roamers = {
  multi_ap_3plus: number;
  multi_ap_5plus: number;
  top_named: Array<{ name: string; aps: number }>;
};

type Telemetry = {
  conference_final?: boolean;
  wireless?: Wireless;
  aps?: Aps;
  roamers?: Roamers;
  hostnames?: Hostnames;
};

function H({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
      {children}
    </h3>
  );
}

/**
 * Band and Wi-Fi generation labels are ours; FortiOS writes them inside the
 * radioband field, e.g. radioband="802.11be (6G)". Query the fragment.
 */
const BAND_Q: Record<string, string> = {
  "6 GHz": "(6G)",
  "5 GHz": "(5G)",
  "2.4 GHz": "(2G)",
};
function phyQuery(label: string): string | null {
  const m = label.match(/\(([a-z]+)\)/);
  return m ? `radioband="802.11${m[1]}` : null;
}

function PctList({
  rows,
  hunt,
}: {
  rows: Array<[string, number]>;
  hunt?: (name: string) => string | null;
}) {
  if (rows.length === 0)
    return <p className="text-xs text-emerald-700">nothing observed yet</p>;
  return (
    <ul className="space-y-1 text-xs tabular-nums">
      {rows.map(([name, v]) => {
        const q = hunt?.(name);
        return (
        <li key={name} className="flex items-center gap-2">
          <span className="w-20 shrink-0 text-emerald-400">
            {q ? <HuntLink q={q}>{name}</HuntLink> : name}
          </span>
          <div className="h-2 flex-1 bg-emerald-950">
            <div
              className="h-full bg-emerald-500"
              style={{ width: `${Math.min(100, v)}%` }}
            />
          </div>
          <span className="w-10 text-right text-emerald-200">{v}%</span>
        </li>
        );
      })}
    </ul>
  );
}

function CountList({
  rows,
  ranked = false,
  hunt,
}: {
  rows: Array<[string, number]>;
  ranked?: boolean;
  hunt?: (name: string) => string;
}) {
  if (rows.length === 0)
    return <p className="text-xs text-emerald-700">nothing observed yet</p>;
  return (
    <ol className="space-y-1 text-xs tabular-nums">
      {rows.map(([name, v], i) => (
        <li key={name} className="flex items-baseline gap-2">
          {ranked && (
            <span className="w-5 shrink-0 text-right text-emerald-600">
              {i + 1}.
            </span>
          )}
          <span className="truncate text-emerald-400">
            {hunt ? <HuntLink q={hunt(name)}>{name}</HuntLink> : name}
          </span>
          <span className="mx-1 flex-1 border-b border-dotted border-emerald-900/60" />
          <span className="text-emerald-200">{v.toLocaleString("en-US")}</span>
        </li>
      ))}
    </ol>
  );
}

export default function WirelessAirspace() {
  const { data } = useTelemetry<Telemetry>();

  const w = data?.wireless;
  const aps = data?.aps;
  const roam = data?.roamers;
  const names = data?.hostnames;
  const final = Boolean(data?.conference_final);
  if (!w)
    return (
      <p className="text-sm text-emerald-600">
        Waiting for wireless events from the controller.
      </p>
    );

  // archive mode ranks APs by their whole-conference totals, not the
  // (permanently zero) live association count
  const apLoad = (r: ApRow) =>
    final ? (r.clients_total ?? r.clients_24h) : r.clients_now;
  const maxLoad = aps?.fleet.length
    ? Math.max(1, ...aps.fleet.map(apLoad))
    : 1;

  return (
    <div className="space-y-8">
      {aps && aps.seen_24h > 0 && (
        <div>
          <H>AP fleet</H>
          {final ? (
            <p className="mb-2 text-xs text-emerald-500">
              <span className="font-bold text-emerald-200">
                {aps.seen_24h}
              </span>{" "}
              APs carried clients during the conference, of{" "}
              <span className="font-bold text-emerald-200">{aps.capacity}</span>{" "}
              deployed. Bars rank each AP by unique devices across the whole
              con; the dim numbers are unique devices on the final day and the
              conference total.
            </p>
          ) : (
            <p className="mb-2 text-xs text-emerald-500">
              <span className="font-bold text-emerald-200">
                {aps.online ?? aps.active}
              </span>{" "}
              APs online (heartbeat within the hour) of{" "}
              <span className="font-bold text-emerald-200">{aps.capacity}</span>{" "}
              capacity;{" "}
              <span className="font-bold text-emerald-200">
                {aps.with_clients ?? aps.active}
              </span>{" "}
              carrying clients right now.
              Bars show devices in the last 15 minutes; the dim numbers are
              unique devices today (since midnight venue time) and since
              power-on. A{" "}
              <span className="font-bold text-red-400">hot</span> AP is carrying
              more than {event.hotAccessPoint} devices right now: that is the deploy-another-AP
              signal.
            </p>
          )}
          <ul className="space-y-1.5 text-xs tabular-nums">
            {aps.fleet.map((r) => (
              <li key={r.sn} className="flex items-center gap-2">
                {!final && (
                <span
                  className="w-2 shrink-0 text-center"
                  title={
                    (r.online ?? r.active)
                      ? "online (heartbeat within the hour)"
                      : "no heartbeat in the last hour"
                  }
                >
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{
                      background: (r.online ?? r.active) ? "#34d399" : "#ef4444",
                      boxShadow: (r.online ?? r.active)
                        ? "0 0 4px #34d39988"
                        : "0 0 4px #ef444488",
                    }}
                  />
                </span>
                )}
                <span
                  className="w-40 shrink-0 truncate md:w-56"
                  title={r.sn}
                >
                  {r.name ? (
                    <HuntLink q={`ap="${r.name}"`}>
                      <span className="text-emerald-200">{r.name}</span>
                    </HuntLink>
                  ) : (
                    <HuntLink q={`sn="${r.sn}"`}>
                      <span className="text-emerald-600">{r.sn}</span>
                    </HuntLink>
                  )}
                </span>
                <div className="h-2 flex-1 bg-emerald-950">
                  <div
                    className="h-full"
                    style={{
                      width: `${(apLoad(r) / maxLoad) * 100}%`,
                      background: !final && r.hot ? "#ef4444" : "#10b981",
                    }}
                  />
                </div>
                {!final && (
                  <span className="w-8 text-right text-emerald-200">
                    {r.clients_now}
                  </span>
                )}
                <span
                  className="w-10 text-right text-emerald-700"
                  title={
                    final
                      ? "unique devices on the final day (venue time)"
                      : "unique devices today (venue time)"
                  }
                >
                  {r.clients_today ?? r.clients_24h}
                </span>
                <span
                  className={
                    "w-10 text-right " +
                    (final ? "text-emerald-200" : "text-emerald-800")
                  }
                  title={
                    final
                      ? "unique devices over the conference"
                      : "unique devices since power-on"
                  }
                >
                  {r.clients_total ?? r.clients_24h}
                </span>
                {!final && (
                  <span className="w-9 text-right">
                    {r.hot && (
                      <span className="text-[10px] font-bold uppercase text-red-400">
                        hot
                      </span>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-emerald-600">
            Unnamed serials get labels as the NOC assigns them; names appear
            here automatically.
          </p>
        </div>
      )}

      <div className="grid gap-8 md:grid-cols-2">
        <div>
          <H>Client radio bands</H>
          <PctList rows={w.client_bands} hunt={(n) => BAND_Q[n] ?? null} />
          <p className="mt-3 mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
            wi-fi generations
          </p>
          <PctList rows={w.client_phys} hunt={phyQuery} />
          <p className="mt-2 text-[11px] text-emerald-600">
            {(w.clients_associated_total ?? w.clients_associated).toLocaleString(
              "en-US",
            )}{" "}
            devices {final ? "joined the network over the conference" : "have joined the network since power-on"}
            {w.clients_joined_today !== undefined
              ? ` (${w.clients_joined_today} ${final ? "on the final day" : "so far today"})`
              : ""}
            ;{" "}
            {(
              w.clients_probing_only_total ?? w.clients_probing_only
            ).toLocaleString("en-US")}{" "}
            more were seen probing without ever joining. Joining means a
            completed association: auth attempts and deauth frames do not
            count.
          </p>
        </div>
        <div>
          {w.ssid_clients.length > 0 ? (
            <>
              <H>Clients per SSID</H>
              <CountList rows={w.ssid_clients} hunt={(n) => `ssid="${n}"`} />
              <p className="mt-3 mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                busiest channels (rogue scan)
              </p>
            </>
          ) : (
            <H>Busiest channels (rogue scan)</H>
          )}
          <CountList rows={w.busiest_channels.slice(0, 5)} hunt={(n) => `channel=${n} `} />
        </div>
      </div>

      <div>
        <H>The airspace</H>
        <p className="mb-2 text-xs text-emerald-500">
          <span className="font-bold text-emerald-200">
            {(w.rogue_aps_unique_total ?? w.rogue_aps_unique).toLocaleString(
              "en-US",
            )}
          </span>{" "}
          <HuntLink q={'logdesc="Rogue AP detected"'}>
            unique foreign BSSIDs
          </HuntLink>{" "}
          detected {final ? "over the conference" : "since power-on"}
          {!final && (
            <> ({w.rogue_aps_unique.toLocaleString("en-US")} in 24h)</>
          )}
          . {event.copy?.airspace ?? "The air is shared with everybody nearby."}
          {w.deauth_24h !== undefined && (
            <>
              {" "}Our APs also logged{" "}
              <span className="font-bold text-emerald-200">
                <HuntLink q={'action="deauth"'}>
                  {w.deauth_24h.toLocaleString("en-US")}
                </HuntLink>
              </span>{" "}
              deauth frames{" "}
              {final
                ? "over the conference"
                : `in 24h (${w.deauth_hour} in the last hour)`}
              . Some of
              that is normal roaming churn; some of it is you people. We see
              you.
            </>
          )}
        </p>
        <div className="grid gap-8 md:grid-cols-2">
          <div>
            <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
              loudest foreign SSIDs
            </p>
            <CountList rows={w.rogue_top_ssids} ranked hunt={(n) => `ssid="${n}"`} />
          </div>
          <div>
            <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
              rogue radio vendors
            </p>
            <CountList rows={w.rogue_top_manufs} ranked hunt={(n) => `manuf="${n}"`} />
          </div>
        </div>
      </div>

      {roam && roam.multi_ap_3plus > 0 && (
        <div>
          <H>Most nomadic devices</H>
          <p className="mb-2 text-xs text-emerald-500">
            <span className="font-bold text-emerald-200">
              {roam.multi_ap_3plus.toLocaleString("en-US")}
            </span>{" "}
            devices {final ? "roamed" : "have roamed"} across 3+ APs{" "}
            {final ? "over the conference" : "since power-on"} (
            {roam.multi_ap_5plus.toLocaleString("en-US")} across 5+). The
            wanderers who named their devices:
          </p>
          {roam.top_named.length > 0 && (
            <ul className="space-y-1 text-xs tabular-nums">
              {roam.top_named.map((r) => (
                <li key={r.name} className="flex items-center gap-2">
                  <span className="w-44 truncate text-emerald-200 md:w-64">
                    <HuntLink q={`hostname="${r.name}"`}>{r.name}</HuntLink>
                  </span>
                  <span className="text-emerald-500">
                    {r.aps} APs visited
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {names && names.chosen.length > 0 && (
        <div>
          <H>The hostname wall</H>
          <p className="mb-2 text-xs text-emerald-500">
            {names.unique_names_total} unique device names seen via DHCP.
            Factory defaults filtered; these are the ones somebody chose:
          </p>
          <div className="flex flex-wrap gap-2">
            {names.chosen.map((n) => (
              <HuntLink
                key={n}
                q={`hostname="${n}"`}
                className="border border-emerald-800/60 bg-emerald-950/40 px-2 py-1 text-xs text-emerald-200 no-underline hover:border-amber-500/60"
              >
                {n}
              </HuntLink>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-emerald-600">
            Name your device something good and earn your spot.
          </p>
        </div>
      )}
    </div>
  );
}
