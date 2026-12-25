import { useEffect, useState } from "react";
import { venueTime } from "../lib/format";
import { ARCHIVE } from "../lib/mode";

const POLL_MS = 5 * 60 * 1000;

type Entry = {
  id: string;
  ts: string;
  tag: "shame" | "fame";
  title: string;
  body: string;
  /** optional raw-log query behind the finding, so readers can check our work */
  hunt?: string | null;
  /** what that query shows, used as the hover text */
  hunt_label?: string | null;
};

/** Shows nothing, its section included, until there is a finding. */
export default function WallOfShame({ wrap }: { wrap: (body: React.ReactNode) => React.ReactNode }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/shame", {
          headers: { Accept: "application/json" },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (alive && Array.isArray(data.entries)) {
          setEntries(
            [...data.entries].sort(
              (a, b) => Date.parse(b.ts) - Date.parse(a.ts),
            ),
          );
        }
      } catch {}
    };
    void load();
    const t = ARCHIVE ? undefined : setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (entries.length === 0) return null;
  const shown = showAll ? entries : entries.slice(0, 3);

  return wrap(
    <div className="space-y-4">
      <p className="text-xs text-emerald-500">
        Findings from the dataset. Fame is earned. Shame is also earned.
        Underlined titles drop you into the raw logs behind the claim; hover
        to see what you will get. Check our work.
      </p>
      <ul className="space-y-3">
        {shown.map((e) => (
          <li
            key={e.id}
            className="border border-emerald-900/60 bg-emerald-950/20 p-3"
          >
            <div className="mb-1 flex flex-wrap items-baseline gap-2">
              <span
                className={
                  "text-[10px] font-bold uppercase tracking-widest " +
                  (e.tag === "shame" ? "text-red-400" : "text-emerald-300")
                }
              >
                {e.tag === "shame" ? "🔥 shame" : "🏆 fame"}
              </span>
              <span className="text-sm font-bold text-emerald-200">
                {e.hunt ? (
                  <a
                    href={`/hunt?q=${encodeURIComponent(e.hunt)}`}
                    title={
                      e.hunt_label
                        ? `${e.hunt_label} · hunt: ${e.hunt}`
                        : `hunt the raw logs: ${e.hunt}`
                    }
                    className="underline decoration-dotted decoration-emerald-700 hover:text-amber-300 hover:decoration-amber-400"
                  >
                    {e.title}
                  </a>
                ) : (
                  e.title
                )}
              </span>
              <span className="ml-auto text-[10px] tabular-nums text-emerald-700">
                {venueTime(Date.parse(e.ts), {
                  weekday: "short",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-emerald-400">
              {e.body}
            </p>
          </li>
        ))}
      </ul>
      {entries.length > 6 && (
        <button
          onClick={() => setShowAll((v) => !v)}
          className="border border-emerald-800/60 px-3 py-1.5 text-xs uppercase tracking-widest text-emerald-400 hover:border-emerald-500"
        >
          {showAll ? "collapse" : `show all ${entries.length}`}
        </button>
      )}
    </div>,
  );
}
