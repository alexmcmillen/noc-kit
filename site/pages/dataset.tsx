import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { event } from "../../event/config";
import { venueUtcLabel } from "../../lib/time";
import RichText from "../components/rich-text";
import { fmtBytes, venueTime } from "../lib/format";
import { ARCHIVE } from "../lib/mode";

type HuntFile = { name: string; stem: string; bytes: number; gz: boolean };

type Pull = {
  downloads: number;
  download_bytes: number;
  hunt_queries: number;
  hunt_bytes: number;
};

export default function Dataset() {
  const [files, setFiles] = useState<HuntFile[]>([]);
  const [pull, setPull] = useState<Pull | null>(null);

  useEffect(() => {
    fetch("/api/hunt/files", { headers: { Accept: "application/json" } })
      .then((r) => r.json())
      .then((j) => setFiles(j.files ?? []))
      .catch(() => {});
    const loadPull = () =>
      fetch("/api/dataset-stats", { headers: { Accept: "application/json" } })
        .then((r) => r.json())
        .then(setPull)
        .catch(() => {});
    loadPull();
    const t = ARCHIVE ? undefined : setInterval(loadPull, 60_000);
    return () => clearInterval(t);
  }, []);

  const totalBytes = files.reduce((a, f) => a + f.bytes, 0);
  return (
    <main className="min-h-screen bg-[#050a06] font-mono text-emerald-100 selection:bg-emerald-400 selection:text-black">
      <div className="mx-auto max-w-3xl px-4 py-8">
        <header className="mb-6">
          <nav className="flex gap-4 text-xs">
            <Link to="/" className="text-emerald-600 hover:text-emerald-300">
              &larr; back to the NOC
            </Link>
            <Link
              to="/hunt"
              className="text-amber-500/80 hover:text-amber-300"
            >
              🔎 hunt the logs
            </Link>
          </nav>
          <h1 className="mt-2 text-2xl font-bold uppercase tracking-[0.25em] text-emerald-300">
            <span className="text-emerald-600">## </span>Take the dataset home
          </h1>
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-emerald-500">
            The whole raw feed is yours: every FortiOS log line, one file per
            UTC day, and all date and time fields inside are UTC too. Venue
            time is {venueUtcLabel()}, so doors at{" "}
            {venueTime(Date.parse(event.startsAt))} is{" "}
            {new Date(event.startsAt).toISOString().slice(11, 16)} in the logs.
            {!ARCHIVE && " Today's file is a snapshot of a log that is still growing."}
            {event.privacy.maskDevices &&
              " Device names and hardware addresses were replaced by made-up ones before the lines were stored."}{" "}
            Bring your own grep.
          </p>
          {files.length > 0 && (
            <p className="mt-1 text-[11px] text-emerald-700">
              {files.length} day file(s), {fmtBytes(totalBytes)} on disk
            </p>
          )}
          {pull && pull.downloads > 0 && (
            <p className="mt-2 border border-emerald-800/60 bg-black/40 px-3 py-2 text-[11px] leading-relaxed text-emerald-500">
              <span className="uppercase tracking-widest text-emerald-600">
                crowd pull
              </span>{" "}
              <span className="text-emerald-200">
                {fmtBytes(pull.download_bytes + pull.hunt_bytes)}
              </span>{" "}
              served to hunters:{" "}
              <span className="text-emerald-300">
                {fmtBytes(pull.download_bytes)}
              </span>{" "}
              in {pull.downloads.toLocaleString()} file download
              {pull.downloads === 1 ? "" : "s"} plus{" "}
              <span className="text-emerald-300">
                {fmtBytes(pull.hunt_bytes)}
              </span>{" "}
              across {pull.hunt_queries.toLocaleString()} hunt quer
              {pull.hunt_queries === 1 ? "y" : "ies"}.
            </p>
          )}
        </header>

        <ul className="mb-6 space-y-1 text-sm tabular-nums">
          {files.length === 0 && (
            <li className="animate-pulse text-xs text-emerald-700">
              ▮ loading the Gibson…
            </li>
          )}
          {files.map((f) => (
            <li key={f.name}>
              <a
                href={`/api/logs/${f.name}`}
                className="text-emerald-300 underline decoration-emerald-800 hover:text-emerald-100"
                download
              >
                {f.name}
              </a>{" "}
              <span className="text-emerald-700">
                {fmtBytes(f.bytes)}
                {f.gz ? ", gzipped" : ""}
              </span>
            </li>
          ))}
        </ul>

        {event.pcaps.length > 0 && (
          <section id="pcaps" className="mb-6 scroll-mt-6">
            <h2 className="text-sm font-bold uppercase tracking-[0.25em] text-emerald-300">
              <span className="text-emerald-600">## </span>Packet captures
            </h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-emerald-500">
              <RichText
                className="text-amber-500/90"
                text={event.copy?.pcaps ?? `${event.pcaps.length} short captures taken on ${event.firewallName}. Open them in Wireshark, or feed them to tshark.`}
              />
            </p>
            <ul className="mt-2 space-y-1 text-sm tabular-nums">
              {event.pcaps.map((p) => (
                <li key={p.name}>
                  <a
                    href={`/api/pcaps/${p.name}`}
                    className="text-emerald-300 underline decoration-emerald-800 hover:text-emerald-100"
                    download
                  >
                    {p.name}
                  </a>{" "}
                  <span className="text-emerald-700">
                    {fmtBytes(p.bytes)} · {p.blurb}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
          scriptable, obviously ·{" "}
          <Link
            to="/api"
            className="text-amber-500/90 normal-case tracking-normal underline decoration-dotted hover:text-amber-300"
          >
            full API reference
          </Link>
        </p>
        <pre className="overflow-x-auto border border-emerald-900/60 bg-black/40 p-3 text-[11px] leading-relaxed text-emerald-400">
{`# grab a day
curl -LO ${location.origin}/api/logs/${files[0]?.name ?? "fortios-YYYY-MM-DD.log.gz"}

# grab everything, and go on where it stopped if the wifi drops
curl -s ${location.origin}/api/logs | jq -r '.files[].name' | \\
  xargs -I{} curl -C - -LO ${location.origin}/api/logs/{}

# search what you took
zgrep 'action="deny"' fortios-*.log.gz | head`}
        </pre>
        <p className="mt-3 text-[11px] leading-relaxed text-emerald-600">
          <RichText
            text={
              event.copy?.dataset ??
              "Find yourself: search for your device's name, MAC or IP. If you don't like what you find, that is between you and your threat model."
            }
          />
        </p>
      </div>
    </main>
  );
}
