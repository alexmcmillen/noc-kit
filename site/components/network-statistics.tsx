import HuntLink from "./hunt-link";
import { event } from "../../event/config";
import { fmtBytes } from "../lib/format";
import { useTelemetry } from "../lib/telemetry";


type Trend = "up" | "down" | "flat";
type TrendRow = [string, number, Trend];

type Stats = {
  protocols: TrendRow[];
  apps: TrendRow[];
  countries: { count: number; top: TrendRow[] };
  export_control: TrendRow[];
  vpn_bypass: TrendRow[];
  social: TrendRow[];
  security: {
    webfilter_blocks: number;
    virus_events: number;
    rogue_aps: number;
    denies: number;
  };
  asn_top: Array<{ asn: string; name: string; bytes: number }> | null;
  asn_top_alltime?: Array<{ asn: string; name: string; bytes: number }> | null;
  tls_versions?: TrendRow[];
};

type Privacy = {
  mac_randomized: number;
  mac_global: number;
  mac_randomized_pct: number;
  quic_443: number;
  tcp_443: number;
  quic_pct: number;
  ipv6_sessions: number;
};

type Dns = {
  queries_24h: number;
  queries_hour: number;
  top_categories: Array<[string, number]>;
  top_names: Array<[string, number]>;
};

type Gateway = {
  attempts_24h: number;
  attempts_1h: number;
  denied_24h: number;
  unique_sources_24h: number;
  top_countries: Array<[string, number]>;
  top_services: Array<[string, number]>;
  top_sources: Array<[string, number]>;
};

type SocialRow = {
  name: string;
  devices: number;
  hits: number;
  hunt?: string | null;
};

type Security24 = {
  anomalies: {
    total: number;
    by_attack: Array<[string, number]>;
    top_srcs?: Array<[string, number]>;
    last?: string | null;
  };
  webfilter: { blocked: number; monitored: number };
  ips_events: number;
  virus_events: number;
  risk_levels?: Array<[string, number]>;
};

type Beacon = {
  srcip: string;
  src_name: string | null;
  dstip: string;
  dstport: string;
  service: string;
  country: string;
  asn: string | null;
  n: number;
  period_s: number;
  regularity_cv: number;
  tier: string;
  bytes: number;
  span_h: number;
};
type BeaconSource = {
  srcip: string;
  name: string | null;
  destinations: number;
  countries: number;
  ports: string[];
  calls: number;
  bytes: number;
  tight: number;
  networks: string[];
};
type Beacons = {
  pairs_analyzed: number;
  candidates: number;
  top: Beacon[];
  sources?: BeaconSource[];
};
type Vpn = {
  companies: Array<{
    name: string;
    devices: number;
    hits: number;
    hunt?: string | null;
  }>;
  endpoints: Array<{
    name: string;
    bytes: number;
    sessions: number;
    countries: string[];
    hunt?: string | null;
  }>;
  tunnel_sessions: number;
  tunnel_bytes: number;
};

type Telemetry = {
  conference_final?: boolean;
  beacons?: Beacons;
  vpn?: Vpn;
  privacy?: Privacy;
  generated_at: string;
  stats?: Stats;
  dns?: Dns;
  gateway?: Gateway;
  social?: { since?: string | null; dating: SocialRow[]; adult: SocialRow[] };
  ai?: {
    since?: string | null;
    total_hits: number;
    total_devices: number;
    apps: SocialRow[];
  };
  security_24h?: Security24;
  /** derived label -> raw log query, emitted by the analyzer */
  hints?: Record<string, string>;
};

/** Protocol names are ours; the logs only carry IANA numbers. */
const PROTO_Q: Record<string, string> = {
  TCP: "proto=6 ",
  UDP: "proto=17 ",
  ICMP: "proto=1 ",
};

function PlainList({
  rows,
  fmt,
  ranked = false,
  hunt,
}: {
  rows: Array<[string, number]>;
  fmt: (v: number) => string;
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
          <span className="text-emerald-200">{fmt(v)}</span>
        </li>
      ))}
    </ol>
  );
}

function Arrow({ t }: { t: Trend | undefined }) {
  // the frozen conference snapshot has no hour-over-hour trend to compare
  if (t === undefined) return null;
  if (t === "up") return <span className="text-emerald-300">↑</span>;
  if (t === "down") return <span className="text-amber-400">↓</span>;
  return <span className="text-emerald-700">→</span>;
}

function H({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
      {children}
    </h3>
  );
}

function RankedList({
  rows,
  fmt,
  ranked = false,
  hunt,
}: {
  rows: TrendRow[];
  fmt: (v: number) => string;
  ranked?: boolean;
  hunt?: (name: string) => string;
}) {
  if (rows.length === 0)
    return <p className="text-xs text-emerald-700">nothing observed yet</p>;
  return (
    <ol className="space-y-1 text-xs tabular-nums">
      {rows.map(([name, v, t], i) => (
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
          <span className="text-emerald-200">{fmt(v)}</span>
          <Arrow t={t} />
        </li>
      ))}
    </ol>
  );
}

function SocialList({ rows }: { rows: SocialRow[] }) {
  if (rows.length === 0)
    return (
      <p className="text-xs text-emerald-700">
        nothing yet. You disappoint.
      </p>
    );
  return (
    <ol className="space-y-1 text-xs tabular-nums">
      {rows.map((r, i) => (
        <li key={r.name} className="flex items-baseline gap-2">
          <span className="w-5 shrink-0 text-right text-emerald-600">
            {i + 1}.
          </span>
          <span className="truncate text-emerald-400">
            {r.hunt ? <HuntLink q={r.hunt}>{r.name}</HuntLink> : r.name}
          </span>
          <span className="mx-1 flex-1 border-b border-dotted border-emerald-900/60" />
          <span className="text-emerald-200">
            {r.devices} {r.devices === 1 ? "device" : "devices"}
          </span>
          <span className="text-emerald-700">({r.hits})</span>
        </li>
      ))}
    </ol>
  );
}

/** Stat tile whose number drops you into the logs behind it. */
function Tile({
  value,
  label,
  q,
}: {
  value: string;
  label: string;
  q?: string;
}) {
  return (
    <div className="border border-emerald-800/60 bg-emerald-950/30 p-3 text-center">
      <div className="text-xl font-bold tabular-nums text-emerald-200">
        {q ? <HuntLink q={q}>{value}</HuntLink> : value}
      </div>
      <div className="mt-1 text-[10px] uppercase tracking-widest text-emerald-500">
        {label}
      </div>
    </div>
  );
}

export default function NetworkStatistics() {
  const { data } = useTelemetry<Telemetry>();

  const s = data?.stats;
  const dns = data?.dns;
  const gw = data?.gateway;
  const social = data?.social;
  const ai = data?.ai;
  const sec = data?.security_24h;
  const beacons = data?.beacons;
  const vpn = data?.vpn;
  const priv = data?.privacy;
  const hints = data?.hints ?? {};
  const final = Boolean(data?.conference_final);
  const span = final ? "full conference" : "24h";
  if (!s)
    return (
      <p className="text-sm text-emerald-600">
        Statistics appear once the FortiGate has been talking for a bit.
      </p>
    );

  const pct = (v: number) => `${v}%`;

  return (
    <div className="space-y-8">
      <p className="text-[11px] uppercase tracking-[0.2em] text-emerald-700">
        {final
          ? "final numbers over the entire conference dataset"
          : "prior 60 minutes; arrows compare against the hour before"}
      </p>

      <div className="grid gap-8 md:grid-cols-2">
        <div>
          <H>Top protocols</H>
          <RankedList
            rows={s.protocols}
            fmt={pct}
            hunt={(n) => PROTO_Q[n] ?? `proto=${n} `}
          />
        </div>
        <div>
          <H>Top applications</H>
          <RankedList rows={s.apps} fmt={fmtBytes} hunt={(n) => `app="${n}"`} />
        </div>
      </div>

      {priv && (
        <div>
          <H>Privacy &amp; protocols ({span})</H>
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="border border-emerald-900/60 p-3">
              <div className="text-2xl font-bold text-emerald-200">
                {priv.mac_randomized_pct}%
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-widest text-emerald-600">
                randomized MACs
              </div>
            </div>
            <div className="border border-emerald-900/60 p-3">
              <div className="text-2xl font-bold text-emerald-200">
                <HuntLink q={'service="udp/443"'}>{priv.quic_pct}%</HuntLink>
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-widest text-emerald-600">
                QUIC on :443
              </div>
            </div>
            <div className="border border-emerald-900/60 p-3">
              <div className="text-2xl font-bold text-emerald-200">
                {priv.ipv6_sessions.toLocaleString("en-US")}
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-widest text-emerald-600">
                IPv6 sessions
              </div>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-emerald-600">
            {priv.mac_randomized.toLocaleString("en-US")} of{" "}
            {(priv.mac_randomized + priv.mac_global).toLocaleString("en-US")}{" "}
            client MACs are randomized: most of you do not trust us with your
            hardware address, which is the correct posture.
            Meanwhile {event.copy?.ipv6 ?? event.name} has logged exactly{" "}
            {priv.ipv6_sessions.toLocaleString("en-US")} IPv6 sessions. The
            future is evenly distributed except for the address space.
          </p>
        </div>
      )}

      {s.tls_versions && s.tls_versions.length > 0 && (
        <div>
          <H>TLS versions observed</H>
          <RankedList
            rows={s.tls_versions}
            fmt={pct}
            hunt={(n) => `tlsver="${n}"`}
          />
          <p className="mt-2 text-[11px] text-emerald-600">
            From SSL inspection metadata only, no decryption. If you are the
            TLS 1.0, we see you.
          </p>
        </div>
      )}

      {((s.asn_top_alltime && s.asn_top_alltime.length > 0) ||
        (s.asn_top && s.asn_top.length > 0)) && (
        <div>
          <H>Top ASN leaderboard</H>
          <p className="mb-2 text-xs text-emerald-500">
            Where the bytes actually come from, attributed to the origin
            autonomous system. Yes, this board is farmable. Yes, someone is
            farming it.
          </p>
          <div className="grid gap-8 md:grid-cols-2">
            {s.asn_top_alltime && s.asn_top_alltime.length > 0 && (
              <div>
                <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                  since the network came up
                </p>
                <ol className="space-y-1 text-xs tabular-nums">
                  {s.asn_top_alltime.map((a, i) => (
                    <li key={a.asn} className="flex items-baseline gap-2">
                      <span className="w-5 shrink-0 text-right text-emerald-600">
                        {i + 1}.
                      </span>
                      <span className="truncate text-emerald-400">
                        {a.name}{" "}
                        <span className="text-emerald-700">({a.asn})</span>
                      </span>
                      <span className="mx-1 flex-1 border-b border-dotted border-emerald-900/60" />
                      <span className="text-emerald-200">
                        {fmtBytes(a.bytes)}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {s.asn_top && s.asn_top.length > 0 && (
              <div>
                <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                  moving right now (last hour)
                </p>
                <ol className="space-y-1 text-xs tabular-nums">
                  {s.asn_top.map((a, i) => (
                    <li key={a.asn} className="flex items-baseline gap-2">
                      <span className="w-5 shrink-0 text-right text-emerald-600">
                        {i + 1}.
                      </span>
                      <span className="truncate text-emerald-400">
                        {a.name}{" "}
                        <span className="text-emerald-700">({a.asn})</span>
                      </span>
                      <span className="mx-1 flex-1 border-b border-dotted border-emerald-900/60" />
                      <span className="text-emerald-200">
                        {fmtBytes(a.bytes)}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="grid gap-8 md:grid-cols-2">
        <div>
          <H>Geographic reach</H>
          <p className="mb-2 text-xs text-emerald-500">
            Traffic to{" "}
            <span className="font-bold text-emerald-200">
              {s.countries.count}
            </span>{" "}
            countries {final ? "over the conference" : "this hour"}
          </p>
          <RankedList rows={s.countries.top} fmt={fmtBytes} ranked hunt={(n) => `dstcountry="${n}"`} />
        </div>
        <div>
          <H>Ways people bypass our inspection</H>
          <RankedList
            rows={s.vpn_bypass}
            fmt={pct}
            ranked
            hunt={(n) => hints[`bypass|${n}`] ?? `app="${n}"`}
          />
          <p className="mt-2 text-[11px] text-emerald-600">
            Good. That is the correct instinct. Carry on.
          </p>
        </div>
      </div>

      {vpn && vpn.companies.length > 0 && (
        <div>
          <H>Who hackers trust: VPN companies ({span})</H>
          <div className="grid gap-8 md:grid-cols-2">
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                by unique devices (control-plane DNS)
              </p>
              <ul className="space-y-1 text-xs tabular-nums">
                {vpn.companies.map((c, i) => (
                  <li key={c.name} className="flex items-center gap-2">
                    <span className="w-4 text-emerald-700">{i + 1}.</span>
                    <span className="flex-1 text-emerald-200">
                      {c.hunt ? (
                        <HuntLink q={c.hunt}>{c.name}</HuntLink>
                      ) : (
                        c.name
                      )}
                    </span>
                    <span className="text-emerald-400">
                      {c.devices} device{c.devices === 1 ? "" : "s"}
                    </span>
                    <span className="w-16 text-right text-emerald-700">
                      {c.hits} hits
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            {vpn.endpoints.length > 0 && (
              <div>
                <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                  tunnel endpoints by network (wg/ovpn/ipsec ports)
                </p>
                <ul className="space-y-1 text-xs tabular-nums">
                  {vpn.endpoints.map((e) => (
                    <li key={e.name} className="flex items-center gap-2">
                      <span className="flex-1 truncate text-emerald-200">
                        {e.hunt ? (
                          <HuntLink q={e.hunt}>{e.name}</HuntLink>
                        ) : (
                          e.name
                        )}
                      </span>
                      <span className="text-emerald-700">
                        {e.sessions} tun
                      </span>
                      <span className="w-16 text-right text-emerald-400">
                        {e.bytes >= 1048576
                          ? `${(e.bytes / 1048576).toFixed(1)} MB`
                          : `${(e.bytes / 1024).toFixed(0)} KB`}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <p className="mt-2 text-[11px] text-emerald-600">
            Brands from VPN control-plane lookups; endpoints from sessions on
            WireGuard, OpenVPN, and IKE ports. The cellular carriers in the
            endpoint list are phones doing Wi-Fi Calling over IPsec, which is
            technically also a tunnel, and we respect it.
          </p>
        </div>
      )}

      {s.export_control.length > 0 && (
        <div>
          <H>Export-control country traffic</H>
          <RankedList rows={s.export_control} fmt={fmtBytes} hunt={(n) => `dstcountry="${n}"`} />
          <p className="mt-2 text-[11px] text-emerald-600">
            Destination country per FortiGuard geo-IP. Mostly CDNs and app
            backends, before anyone panics.
          </p>
        </div>
      )}

      <div>
        <H>Security &amp; privacy stats ({span})</H>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {(
            [
              [
                sec?.webfilter.blocked ?? s.security.webfilter_blocks,
                "web blocked",
                'action="blocked"',
              ],
              [
                sec?.webfilter.monitored ?? 0,
                "web monitored",
                'subtype="webfilter"',
              ],
              [
                sec?.virus_events ?? s.security.virus_events,
                "viruses seen",
                'subtype="virus"',
              ],
              [sec?.anomalies.total ?? 0, "dos anomalies", 'subtype="anomaly"'],
            ] as const
          ).map(([v, l, q]) => (
            // a zero tile has nothing behind it, so it gets no link
            <Tile
              key={l}
              value={String(v)}
              label={l}
              q={v > 0 ? q : undefined}
            />
          ))}
        </div>
        {sec && (sec.risk_levels?.length ?? 0) > 0 && (
          <p className="mt-2 text-xs tabular-nums text-emerald-400">
            risky sessions by FortiGuard client reputation:{" "}
            {(sec.risk_levels ?? []).map(([lvl, n], i) => (
              <span key={lvl}>
                {i > 0 && " · "}
                <HuntLink q={`crlevel="${lvl}"`}>
                  {lvl} {n}
                </HuntLink>
              </span>
            ))}
          </p>
        )}
        <p className="mt-2 text-[11px] text-emerald-600">
          Most profiles run in monitor mode, so "monitored" is the honest
          number: seen and logged, not stopped. Viruses seen: we are not
          decrypting your traffic, so take that with the appropriate shaker
          of salt.
        </p>
      </div>

      {sec && sec.anomalies.total > 0 && (
        <div>
          <H>🚨 Network anomaly detection ({span})</H>
          <div className="grid gap-8 md:grid-cols-2">
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                attack types (FortiOS DoS sensor)
              </p>
              <PlainList
                rows={sec.anomalies.by_attack}
                fmt={(v) => `${v} events`}
                hunt={(n) => `attack="${n}"`}
              />
            </div>
            {(sec.anomalies.top_srcs?.length ?? 0) > 0 && (
              <div>
                <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                  most active sources
                </p>
                <PlainList
                  rows={sec.anomalies.top_srcs ?? []}
                  fmt={(v) => `${v} events`}
                  hunt={(n) => `srcip=${n} `}
                />
              </div>
            )}
          </div>
          <p className="mt-2 text-[11px] text-emerald-600">
            udp_flood at a hacker con is somebody's WireGuard tunnel having a
            great time. Detected, not blocked.
          </p>
        </div>
      )}

      {beacons && beacons.top.length > 0 && (
        <div>
          <H>📡 Beacon watch ({span})</H>
          <p className="mb-2 text-xs text-emerald-500">
            Conversations with a pulse:{" "}
            <span className="font-bold text-emerald-200">
              {beacons.candidates}
            </span>{" "}
            of {beacons.pairs_analyzed.toLocaleString("en-US")} src/dst pairs
            phone the same public IP on a steady cadence for 30+ minutes.
            Regular is not guilty: NTP, push notifications, and smart junk all
            beacon. But so does C2, and jitter is listed too.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="text-[10px] uppercase tracking-widest text-emerald-600">
                  <th className="pr-3 font-normal">source</th>
                  <th className="pr-3 font-normal">destination</th>
                  <th className="pr-3 font-normal">owner</th>
                  <th className="pr-3 text-right font-normal">cadence</th>
                  <th className="pr-3 text-right font-normal">calls</th>
                  <th className="pr-3 font-normal">rhythm</th>
                  <th className="text-right font-normal">volume</th>
                </tr>
              </thead>
              <tbody>
                {beacons.top.map((b) => (
                  <tr
                    key={`${b.srcip}-${b.dstip}-${b.dstport}`}
                    className="border-t border-emerald-900/40"
                  >
                    <td className="py-1 pr-3">
                      <HuntLink q={`srcip=${b.srcip} `}>
                        <span
                          className={
                            b.src_name ? "text-emerald-200" : "text-emerald-400"
                          }
                        >
                          {b.src_name ?? b.srcip}
                        </span>
                      </HuntLink>
                    </td>
                    <td className="pr-3">
                      <a
                        href={`/hunt?q=${encodeURIComponent(`dstip=${b.dstip} `)}`}
                        className="text-emerald-400 underline decoration-emerald-900 hover:text-emerald-200"
                        title="hunt this destination in the raw logs"
                      >
                        {b.dstip}
                        {b.dstport !== "?" && `:${b.dstport}`}
                      </a>
                    </td>
                    <td className="pr-3 text-emerald-500">
                      {(b.asn ?? "?").split(" - ")[0]}{" "}
                      <span className="text-emerald-700">{b.country}</span>
                    </td>
                    <td className="pr-3 text-right text-emerald-300">
                      {b.period_s >= 90
                        ? `${Math.round(b.period_s / 60)}m`
                        : `${b.period_s}s`}
                    </td>
                    <td className="pr-3 text-right text-emerald-300">
                      {b.n}
                      <span className="text-emerald-700">
                        /{b.span_h}h
                      </span>
                    </td>
                    <td className="pr-3">
                      <span
                        className={
                          b.tier === "metronomic"
                            ? "text-red-400"
                            : b.tier === "regular"
                              ? "text-amber-400"
                              : "text-emerald-500"
                        }
                      >
                        {b.tier}
                      </span>
                    </td>
                    <td className="text-right text-emerald-400">
                      {b.bytes >= 1048576
                        ? `${(b.bytes / 1048576).toFixed(1)} MB`
                        : `${(b.bytes / 1024).toFixed(1)} KB`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[11px] text-emerald-600">
            Ranked by repetitions weighted by regularity. Source and
            destination both link into the hunt console; pull the thread
            yourself. If your hostname is in this table next to a bulletproof
            hoster, we should talk.
          </p>

          {beacons.sources && beacons.sources.length > 0 && (
            <div className="mt-6">
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                correlation: one source, many beacons
              </p>
              <p className="mb-2 text-xs text-emerald-500">
                A host holding a cadence to one destination is ordinary. The
                same host doing it to dozens of destinations across many
                networks is a different animal, and the shape tells you which:
                a VPN client scoring exit nodes, a monitoring probe, a scanner,
                or something that genuinely wants a look around.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-widest text-emerald-600">
                      <th className="pr-3 font-normal">source</th>
                      <th className="pr-3 text-right font-normal">dests</th>
                      <th className="pr-3 text-right font-normal">countries</th>
                      <th className="pr-3 text-right font-normal">calls</th>
                      <th className="pr-3 font-normal">ports</th>
                      <th className="font-normal">networks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {beacons.sources.map((sc) => (
                      <tr
                        key={sc.srcip}
                        className="border-t border-emerald-900/40"
                      >
                        <td className="py-1 pr-3">
                          <HuntLink q={`srcip=${sc.srcip} `}>
                            <span className="text-emerald-200">
                              {sc.name ?? sc.srcip}
                            </span>
                          </HuntLink>
                          {sc.name && (
                            <span className="ml-1 text-emerald-700">
                              {sc.srcip}
                            </span>
                          )}
                        </td>
                        <td
                          className={
                            "pr-3 text-right " +
                            (sc.destinations >= 20
                              ? "font-bold text-amber-400"
                              : "text-emerald-300")
                          }
                        >
                          {sc.destinations}
                        </td>
                        <td className="pr-3 text-right text-emerald-300">
                          {sc.countries}
                        </td>
                        <td className="pr-3 text-right text-emerald-300">
                          {sc.calls}
                        </td>
                        <td className="pr-3 text-emerald-500">
                          {sc.ports.join(", ") || "icmp"}
                        </td>
                        <td className="text-emerald-500">
                          {sc.networks.join(", ") || "?"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {event.copy?.beacons && (
                <p className="mt-2 text-[11px] text-emerald-600">{event.copy.beacons}</p>
              )}
            </div>
          )}
        </div>
      )}

      {dns && dns.queries_24h > 0 && (
        <div>
          <H>DNS visibility</H>
          <p className="mb-2 text-xs text-emerald-500">
            {final ? (
              <>
                <span className="font-bold text-emerald-200">
                  {dns.queries_24h.toLocaleString("en-US")}
                </span>{" "}
                queries logged over the conference
              </>
            ) : (
              <>
                <span className="font-bold text-emerald-200">
                  {dns.queries_hour.toLocaleString("en-US")}
                </span>{" "}
                queries this hour,{" "}
                <span className="font-bold text-emerald-200">
                  {dns.queries_24h.toLocaleString("en-US")}
                </span>{" "}
                in 24h
              </>
            )}
          </p>
          <div className="grid gap-8 md:grid-cols-2">
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                top categories ({span})
              </p>
              <PlainList
                rows={dns.top_categories}
                fmt={(v) => v.toLocaleString("en-US")}
                hunt={(n) => `catdesc="${n}"`}
              />
            </div>
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                most-resolved names ({span})
              </p>
              <PlainList
                rows={dns.top_names}
                fmt={(v) => v.toLocaleString("en-US")}
                hunt={(n) => `qname="${n}"`}
              />
            </div>
          </div>
        </div>
      )}

      {gw && gw.attempts_24h > 0 && (
        <div>
          <H>Who is knocking on the Gibson</H>
          <p className="mb-2 text-xs text-emerald-500">
            The internet found our WAN address.{" "}
            <span className="font-bold text-emerald-200">
              {gw.attempts_24h.toLocaleString("en-US")}
            </span>{" "}
            connection attempts to the gateway itself{" "}
            {final ? "over the conference" : "in 24h"} from{" "}
            <span className="font-bold text-emerald-200">
              {gw.unique_sources_24h.toLocaleString("en-US")}
            </span>{" "}
            unique sources,{" "}
            <span className="font-bold text-emerald-200">
              {gw.denied_24h.toLocaleString("en-US")}
            </span>{" "}
            denied. None of this is attendee traffic.
          </p>
          <div className="grid gap-8 md:grid-cols-3">
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                top source countries
              </p>
              <PlainList
                rows={gw.top_countries}
                fmt={(v) => v.toLocaleString("en-US")}
                ranked
                hunt={(n) => `srccountry="${n}"`}
              />
            </div>
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                services probed
              </p>
              <PlainList
                rows={gw.top_services}
                fmt={(v) => v.toLocaleString("en-US")}
                ranked
                hunt={(n) => `service="${n}"`}
              />
            </div>
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                loudest sources
              </p>
              <PlainList
                rows={gw.top_sources}
                fmt={(v) => v.toLocaleString("en-US")}
                ranked
                hunt={(n) => `srcip=${n} `}
              />
            </div>
          </div>
          <p className="mt-2 text-[11px] text-emerald-600">
            Telnet still number one after all these years. Beautiful.
          </p>
        </div>
      )}

      {ai && ai.apps.length > 0 && (
        <div>
          <H>🤖 Top AI at a hacker con</H>
          <div className="grid gap-8 md:grid-cols-2">
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                assistants by sessions (all time)
              </p>
              <SocialList rows={ai.apps} />
            </div>
            <div className="grid grid-cols-2 gap-3 self-start">
              <Tile
                value={String(ai.total_devices)}
                label="devices using AI"
                q='appcat="GenAI" '
              />
              <Tile
                value={String(ai.total_hits)}
                label="AI sessions logged"
                q='appcat="GenAI" '
              />
              {ai.apps[0] && ai.apps[1] && (
                <div className="col-span-2">
                  <p className="text-[11px] leading-relaxed text-emerald-600">
                    <span className="font-bold text-emerald-300">
                      {ai.apps[0].name}
                    </span>{" "}
                    leads {ai.apps[1].name} by{" "}
                    {(ai.apps[0].hits / Math.max(1, ai.apps[1].hits)).toFixed(1)}
                    x on sessions and {ai.apps[0].devices} devices to{" "}
                    {ai.apps[1].devices}. Make of that what you will.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {event.privacy.socialPanel && social && (social.dating.length > 0 || social.adult.length > 0) && (
        <div>
          <H>💕 Hacker social preferences</H>
          <div className="grid gap-8 md:grid-cols-2">
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                top dating apps (all time)
              </p>
              <SocialList rows={social.dating} />
            </div>
            <div>
              <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
                top adult sites (all time)
              </p>
              <SocialList rows={social.adult} />
            </div>
          </div>
          <p className="mt-2 text-[11px] text-emerald-600">
            FortiGuard DNS/web category sightings only, no payloads
            inspected. Devices = unique clients seen resolving the service.
            Running tally since {social.since ?? "the first log"}. No
            judgment, it is a long conference.
          </p>
        </div>
      )}
    </div>
  );
}
