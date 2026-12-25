import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { event } from "../../event/config";
import type { HuntMatch } from "../../hunt/engine";
import HuntChallenges from "../components/hunt-challenges";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { fmtBytes } from "../lib/format";
import { cancel, downloadedBytes, search } from "../lib/hunt-client";
import { ARCHIVE } from "../lib/mode";

type HuntFile = { name: string; stem: string; bytes: number; gz: boolean };

type Mode = "plain" | "regex";
type Order = "desc" | "asc";
type Active = { q: string; not: string; mode: Mode; file: string; order: Order };

/**
 * The archive searches by downloading blocks of the logs. After this much
 * without a screenful of matches it stops and asks, so that a search for
 * something that isn't there doesn't use up a phone's data plan.
 */
const DOWNLOAD_PAUSE = 30e6;

/** Every pattern here has to match text FortiOS really writes. */
const QUICK_FILTERS: Array<{ label: string; q: string; mode?: Mode; hint: string }> = [
  { label: "denied", q: 'action="deny"', hint: "blocked sessions" },
  { label: "wireless", q: 'subtype="wireless"', hint: "AP + client radio events" },
  { label: "dns", q: 'subtype="dns"', hint: "every DNS query we saw" },
  { label: "dhcp leases", q: 'dhcp_msg="Ack"', hint: "hostname + IP handouts" },
  { label: "rogue APs", q: "rogue-ap-", hint: "neighbouring/rogue radios" },
  { label: "gate knocks", q: 'subtype="local"', hint: "traffic aimed at the firewall itself" },
  ...(event.privacy.adminEvents ? [{ label: "admin logins", q: 'action="login"', hint: "logins to the gate" }] : []),
  { label: "app control", q: 'subtype="app-ctrl"', hint: "identified applications" },
  { label: "web filter", q: 'subtype="webfilter"', hint: "categorized web requests" },
  { label: "utm blocks", q: 'utmaction="block"', hint: "blocked by a security profile" },
  { label: "anomalies", q: 'type="anomaly"', hint: "floods + scans the DoS engine caught" },
  { label: "critical", q: 'crlevel="critical"', hint: "highest-severity ratings" },
  { label: "proxy avoidance", q: 'catdesc="Proxy Avoidance"', hint: "VPN + tunnel traffic" },
  {
    label: "china traffic",
    q: 'dstcountry="China"',
    hint: "sessions destined for China",
  },
  {
    label: "rfc1918 sources",
    q: "srcip=(10|172|192)\\.",
    mode: "regex",
    hint: "regex example: internal sources",
  },
];

/**
 * FortiOS stamps are UTC (tz="+0000"). Attendees think in venue time, so each
 * row gets a local-time chip derived from the line's own date/time/tz fields.
 * The raw line is left untouched for copy and download.
 */
function localStamp(text: string): string | null {
  const m = text.match(
    /date=(\d{4}-\d{2}-\d{2}) time=(\d{2}:\d{2}:\d{2})(?:.*?tz="([+-]\d{4})")?/,
  );
  if (!m) return null;
  const tz = m[3] ? `${m[3].slice(0, 3)}:${m[3].slice(3)}` : "Z";
  const ts = Date.parse(`${m[1]}T${m[2]}${tz}`);
  if (!Number.isFinite(ts)) return null;
  const d = new Date(ts);
  const t = d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return d.toDateString() === new Date().toDateString()
    ? t
    : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${t}`;
}

/** Highlights the matches inside a raw line, in both plain and regex mode. */
function Line({
  text,
  needle,
  mode,
}: {
  text: string;
  needle: string;
  mode: Mode;
}) {
  const parts = useMemo<React.ReactNode[]>(() => {
    if (!needle) return [text];
    const out: React.ReactNode[] = [];
    let k = 0;

    if (mode === "regex") {
      let re: RegExp;
      try {
        re = new RegExp(needle, "gi");
      } catch {
        return [text];
      }
      let last = 0;
      for (const m of text.matchAll(re)) {
        const at = m.index ?? 0;
        // A zero-width match would loop forever on the highlight pass.
        if (!m[0]) break;
        if (at > last) out.push(text.slice(last, at));
        out.push(
          <mark key={k++} className="bg-emerald-400 text-black">
            {m[0]}
          </mark>,
        );
        last = at + m[0].length;
      }
      out.push(text.slice(last));
      return out;
    }

    const lower = text.toLowerCase();
    const n = needle.toLowerCase();
    let i = 0;
    while (true) {
      const hit = lower.indexOf(n, i);
      if (hit === -1) break;
      if (hit > i) out.push(text.slice(i, hit));
      out.push(
        <mark key={k++} className="bg-emerald-400 text-black">
          {text.slice(hit, hit + needle.length)}
        </mark>,
      );
      i = hit + needle.length;
    }
    out.push(text.slice(i));
    return out;
  }, [text, needle, mode]);

  return <>{parts}</>;
}

export default function Hunt() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    // Downloads moved to their own page; the anchor scroll here lost a fight
    // with the live-streaming results reflowing under it. Old links redirect.
    if (location.hash === "#dataset") {
      navigate("/dataset", { replace: true });
      return;
    }
    if (location.hash) {
      const el = document.getElementById(location.hash.slice(1));
      if (el) setTimeout(() => el.scrollIntoView(), 50);
    }
  }, [location.hash, navigate]);
  const [files, setFiles] = useState<HuntFile[]>([]);
  const [query, setQuery] = useState("");
  const [exclude, setExclude] = useState("");
  const [mode, setMode] = useState<Mode>("plain");
  const [fileSel, setFileSel] = useState("all");
  const [order, setOrder] = useState<Order>("desc");
  const [wrap, setWrap] = useState(true);

  const [results, setResults] = useState<HuntMatch[]>([]);
  const [active, setActive] = useState<Active | null>(null);
  /** Set when a search stopped to ask before it downloads more. */
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const [done, setDone] = useState(false);
  const [scanned, setScanned] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoLoad, setAutoLoad] = useState(true);

  const [live, setLive] = useState(!ARCHIVE);

  const runRef = useRef(0);
  const cursorRef = useRef<string | null>(null);
  const tailRef = useRef<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    fetch("/api/hunt/files", { headers: { Accept: "application/json" } })
      .then((r) => r.json())
      .then((j) => setFiles(j.files ?? []))
      .catch(() => {});
  }, []);

  /**
   * Pages slices until there is a screenful of matches or the dataset is
   * exhausted. The cursor lives in a ref as well as state: consecutive slices
   * chain within one call, and React state would be a render behind.
   */
  const page = useCallback(async (run: number, a: Active, startCursor: string | null, want: number) => {
    setScanning(true);
    setError(null);
    setPausedAt(null);
    const before = downloadedBytes();
    let cur = startCursor;
    let got = 0;
    try {
      while (runRef.current === run) {
        const r = await search({ ...a, cursor: cur ?? undefined });
        if (runRef.current !== run) return;
        if ("error" in r) {
          setError(r.error);
          setAutoLoad(false);
          return;
        }
        if (r.matches.length) setResults((prev) => [...prev, ...r.matches]);
        setScanned((prev) => prev + r.scanned_bytes);
        cur = r.cursor;
        cursorRef.current = cur;
        got += r.matches.length;

        if (r.done || !cur) {
          setDone(true);
          return;
        }
        if (got >= want) return;
        const spent = downloadedBytes() - before;
        if (spent > DOWNLOAD_PAUSE) {
          setPausedAt(spent);
          setAutoLoad(false);
          return;
        }
      }
    } catch {
      if (runRef.current === run) {
        setError("search failed, try again");
        setAutoLoad(false);
      }
    } finally {
      if (runRef.current === run) setScanning(false);
    }
  }, []);

  const startHunt = useCallback(
    (a: Active) => {
      const run = ++runRef.current;
      if (ARCHIVE) cancel();
      cursorRef.current = null;
      tailRef.current = null;
      setResults([]);
      setError(null);
      setDone(false);
      setScanned(0);
      setActive(a);
      void page(run, a, null, 100);
    },
    [page],
  );

  const loadMore = useCallback(() => {
    if (scanning || done || !active) return;
    void page(runRef.current, active, cursorRef.current, 100);
  }, [scanning, done, active, page]);

  // Land on the page already watching the feed: an empty newest-first hunt
  // fills the screen with the latest lines and live tailing takes over.
  const bootRef = useRef(false);
  useEffect(() => {
    if (bootRef.current) return;
    bootRef.current = true;
    const sp = new URLSearchParams(window.location.search);
    const dq = sp.get("q");
    if (dq) {
      const dm: Mode = sp.get("mode") === "regex" ? "regex" : "plain";
      setQuery(dq);
      setMode(dm);
      startHunt({ q: dq, not: "", mode: dm, file: "all", order: "desc" });
      return;
    }
    startHunt({ q: "", not: "", mode: "plain", file: "all", order: "desc" });
  }, [startHunt]);

  /**
   * Live tail: poll for bytes appended since the parked cursor, prepend the
   * new lines (view is newest-first, batches arrive chronological). Only
   * sensible when watching all days newest-first; a day-scoped or
   * oldest-first hunt pauses the stream.
   */
  useEffect(() => {
    if (!live || !active) return;
    if (active.file !== "all" || active.order !== "desc") return;
    let stop = false;
    const tick = async () => {
      // Drain up to 4 slices per tick: the gate ships in bursts, and one
      // 500-line slice may not cover a burst.
      for (let i = 0; i < 4 && !stop; i++) {
        try {
          const json = await search({
            ...active,
            tail: true,
            limit: 500,
            cursor: tailRef.current ?? undefined,
          });
          if (stop || "error" in json) return;
          const wasInit = tailRef.current === null;
          if (json.cursor) tailRef.current = json.cursor;
          const batch = json.matches;
          if (!wasInit && batch.length) {
            setResults((prev) =>
              [...batch.slice().reverse(), ...prev].slice(0, 3000),
            );
          }
          if (batch.length < 500) return;
        } catch {
          return;
        }
      }
    };
    void tick();
    const t = setInterval(() => void tick(), 3000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [live, active]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !autoLoad) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore();
      },
      { rootMargin: "600px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [loadMore, autoLoad]);

  const stop = useCallback(() => {
    runRef.current++;
    if (ARCHIVE) cancel();
    setScanning(false);
    setAutoLoad(false);
  }, []);

  const runQuick = useCallback(
    (q: string, m: Mode) => {
      setQuery(q);
      setMode(m);
      setAutoLoad(true);
      startHunt({ q, not: exclude, mode: m, file: fileSel, order });
    },
    [exclude, fileSel, order, startHunt],
  );

  const copyAll = useCallback(() => {
    void navigator.clipboard?.writeText(
      results.map((r) => r.text).join("\n"),
    );
  }, [results]);

  const downloadAll = useCallback(() => {
    const blob = new Blob([results.map((r) => r.text).join("\n")], {
      type: "text/plain",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "noc-hunt.log";
    a.click();
    URL.revokeObjectURL(url);
  }, [results]);

  const totalBytes = files.reduce((a, f) => a + f.bytes, 0);
  const activeHint = active
    ? [
        active.q ? `match ${active.mode === "regex" ? "/re/" : '"sub"'}` : "all lines",
        active.not ? `excluding "${active.not}"` : null,
        active.file === "all" ? "all days" : active.file.replace("fortios-", ""),
        active.order === "desc" ? "newest first" : "oldest first",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <main className="min-h-screen bg-[#050a06] font-mono text-emerald-100 selection:bg-emerald-400 selection:text-black">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <header className="mb-6">
          <Link
            to="/"
            className="text-xs text-emerald-600 hover:text-emerald-300"
          >
            &larr; back to the NOC
          </Link>
          <h1 className="mt-2 text-2xl font-bold uppercase tracking-[0.25em] text-emerald-300">
            <span className="text-emerald-600">## </span>Hunt
          </h1>
          <p className="mt-2 max-w-3xl text-xs leading-relaxed text-emerald-500">
            The raw FortiOS syslog feed from {event.firewallName}, searchable
            from the first event. Same dataset the dashboard is built from
            {event.privacy.maskDevices
              ? ", with device names and hardware addresses replaced by made-up ones"
              : ", no filtering, no anonymization"}
            . Find yourself, find your friends, find whoever is flooding the
            DNS. BYO analysis.
            {ARCHIVE &&
              " The conference is over and nothing new comes in. Searches run in your browser, on pieces of the logs it downloads as it goes."}
          </p>
          {files.length > 0 && (
            <p className="mt-1 text-[11px] text-emerald-700">
              {files.length} day file(s), {fmtBytes(totalBytes)} on disk
              {" · "}
              <Link
                to="/dataset"
                className="text-amber-500/90 underline decoration-dotted hover:text-amber-300"
              >
                ⬇ download the whole dataset
              </Link>
              {event.pcaps.length > 0 && (
                <>
                  {" · "}
                  <Link
                    to="/dataset#pcaps"
                    className="text-amber-500/90 underline decoration-dotted hover:text-amber-300"
                  >
                    ⬇ {event.pcaps.length} packet captures
                  </Link>
                </>
              )}
            </p>
          )}
        </header>

        <form
          className="mb-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            setAutoLoad(true);
            startHunt({ q: query, not: exclude, mode, file: fileSel, order });
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                mode === "regex"
                  ? "regex, e.g. srcip=10\\.20\\.\\d+\\.\\d+"
                  : 'substring, e.g. action="deny" or an IP or hostname'
              }
              className="min-w-64 flex-1 border border-emerald-800/60 bg-black/60 px-3 py-2 text-sm text-emerald-100 placeholder:text-emerald-800 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setMode(mode === "plain" ? "regex" : "plain")}
              className={`border px-2 py-2 text-xs uppercase tracking-widest ${
                mode === "regex"
                  ? "border-amber-500 text-amber-300"
                  : "border-emerald-800/60 text-emerald-500"
              }`}
              title={mode === "regex" ? "regex mode on" : "switch to regex mode"}
            >
              .*
            </button>
            <button
              type="submit"
              className="border border-emerald-500 bg-emerald-950/40 px-4 py-2 text-xs font-bold uppercase tracking-widest text-emerald-200 hover:bg-emerald-900/40"
            >
              hunt
            </button>
            {scanning && (
              <button
                type="button"
                onClick={stop}
                className="border border-amber-600/60 px-3 py-2 text-xs uppercase tracking-widest text-amber-300 hover:border-amber-400"
              >
                stop
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              value={exclude}
              onChange={(e) => setExclude(e.target.value)}
              placeholder="exclude lines containing… (optional)"
              className="min-w-0 basis-full border border-emerald-900/60 bg-black/60 px-3 py-1.5 text-emerald-200 placeholder:text-emerald-800 focus:border-emerald-600 focus:outline-none sm:basis-auto sm:flex-1"
            />
            <select
              value={fileSel}
              onChange={(e) => setFileSel(e.target.value)}
              className="border border-emerald-800/60 bg-black/60 px-2 py-1.5 text-emerald-300 focus:outline-none"
            >
              <option value="all">all days</option>
              {files.map((f) => (
                <option key={f.stem} value={f.stem}>
                  {f.stem.replace("fortios-", "")} ({fmtBytes(f.bytes)}
                  {f.gz ? " gz" : ""})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setOrder(order === "desc" ? "asc" : "desc")}
              className="border border-emerald-800/60 px-2 py-1.5 text-emerald-400 hover:border-emerald-500"
              title="which day the scan starts from"
            >
              {order === "desc" ? "newest first" : "oldest first"}
            </button>
            {!ARCHIVE && (
              <button
                type="button"
                onClick={() => setLive((v) => !v)}
                title="stream new lines as the gate logs them"
                className={`flex items-center gap-1.5 border px-2 py-1.5 uppercase tracking-widest ${
                  live
                    ? "border-emerald-500 bg-emerald-950/40 text-emerald-200"
                    : "border-emerald-900/60 text-emerald-600 hover:border-emerald-600"
                }`}
              >
                <span
                  className={`inline-block size-1.5 rounded-full ${
                    live ? "animate-pulse bg-emerald-400" : "bg-emerald-800"
                  }`}
                />
                live
              </button>
            )}
          </div>
        </form>

        <div className="mb-5 flex flex-wrap gap-2">
          {QUICK_FILTERS.map((f) => (
            <button
              key={f.label}
              type="button"
              title={`${f.hint}: ${f.q}`}
              onClick={() => runQuick(f.q, f.mode ?? "plain")}
              className={`border px-2 py-1 text-[11px] hover:text-emerald-200 ${
                active?.q === f.q
                  ? "border-emerald-500 bg-emerald-950/40 text-emerald-200"
                  : "border-emerald-900/60 text-emerald-500 hover:border-emerald-600"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <HuntChallenges />

        {active !== null && (
          <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-emerald-600">
            <span>
              {results.length.toLocaleString("en-US")} match(es),{" "}
              {fmtBytes(scanned)} scanned
            </span>
            <span className="text-emerald-800">{activeHint}</span>
            {live &&
              active.file === "all" &&
              active.order === "desc" && (
                <span className="text-emerald-400">● streaming</span>
              )}
            {scanning && <span className="animate-pulse">… hunting</span>}
            {done && !scanning && <span>· end of dataset</span>}
            {!done && !scanning && !autoLoad && !pausedAt && <span>· paused</span>}
            {pausedAt !== null && (
              <span className="text-amber-400">
                · paused after downloading {fmtBytes(pausedAt)}, "keep hunting" goes on from here
              </span>
            )}
            {results.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={copyAll}
                  className="text-emerald-500 underline decoration-dotted hover:text-emerald-300"
                >
                  copy
                </button>
                <button
                  type="button"
                  onClick={downloadAll}
                  className="text-emerald-500 underline decoration-dotted hover:text-emerald-300"
                >
                  download
                </button>
                <button
                  type="button"
                  onClick={() => setWrap(!wrap)}
                  className="text-emerald-500 underline decoration-dotted hover:text-emerald-300"
                >
                  {wrap ? "truncate lines" : "wrap lines"}
                </button>
              </>
            )}
          </div>
        )}
        {error && <p className="mb-2 text-xs text-amber-400">{error}</p>}

        <div className="space-y-px text-[11px] leading-relaxed">
          {results.map((r, i) => (
            <div
              key={i}
              className={`border-l-2 border-emerald-900/40 bg-black/40 py-1 pl-2 text-emerald-300/90 hover:border-emerald-500 hover:bg-emerald-950/30 ${
                wrap ? "break-all" : "overflow-x-auto whitespace-nowrap"
              }`}
            >
              {localStamp(r.text) && (
                <span className="mr-2 select-none text-[10px] text-emerald-600">
                  {localStamp(r.text)}
                </span>
              )}
              <Line
                text={r.text}
                needle={active?.q ?? ""}
                mode={active?.mode ?? "plain"}
              />
            </div>
          ))}
        </div>

        {active !== null &&
          !done &&
          !scanning && (
            <button
              type="button"
              onClick={() => {
                setAutoLoad(true);
                loadMore();
              }}
              className="mt-4 border border-emerald-800/60 px-4 py-2 text-xs uppercase tracking-widest text-emerald-400 hover:border-emerald-500"
            >
              keep hunting
            </button>
          )}
        {active !== null && done && !scanning && results.length === 0 && (
          <p className="mt-2 text-xs text-emerald-700">
            No matches in {active.file === "all" ? "the archive" : active.file}.
            Try a shorter substring: FortiOS quotes some values and not others,
            so <code className="text-emerald-400">srcip=172.31</code> beats{" "}
            <code className="text-emerald-400">srcip="172.31"</code>.
          </p>
        )}
        <div ref={sentinelRef} />

        <div className="mt-10 border-t border-emerald-900/50 pt-4 text-xs text-emerald-600">
          Want the raw files?{" "}
          <Link
            to="/dataset"
            className="text-amber-500/90 underline decoration-dotted hover:text-amber-300"
          >
            Take the whole dataset home
          </Link>
          {" "}(per-day downloads) or script it with the{" "}
          <Link
            to="/api"
            className="text-amber-500/90 underline decoration-dotted hover:text-amber-300"
          >
            API
          </Link>
          .
        </div>

        {active === null && (
          <div className="space-y-2 text-xs text-emerald-700">
            <p>
              Enter a pattern and hit hunt, or grab a quick filter above. Logs
              are FortiOS key=value format, so field searches like{" "}
              <code className="text-emerald-400">srcip=172.31.1.42</code> or{" "}
              <code className="text-emerald-400">qname=example.com</code> work
              as plain substrings.
            </p>
            <p>
              Raw log timestamps are UTC (tz=+0000); the highlighted chip on
              each row converts to your local time. Results come newest
              first, and scanning is budget-bounded per request, so big
              searches stream in as you scroll. Use the exclude box to
              drop noisy lines, and regex mode for anything structural.
            </p>
          </div>
        )}
      </div>
    </main>
  );
}
