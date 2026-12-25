import { Fragment, useCallback, useEffect, useState } from "react";
import { hunt } from "../../event/challenges";
import { event } from "../../event/config";
import type { Banner, Challenge } from "../../lib/challenge-types";
import { WAVES, normalizeAnswer, openWaves, opens, pointsFor } from "../../lib/challenges";
import { fmtBytes } from "../lib/format";
import RichText from "./rich-text";

/**
 * Hunt challenges: a scavenger hunt over the raw dataset. Answers are SHA-256
 * hashes in the page itself, so reversing one is also a solve. The server checks
 * every answer again before it counts.
 */

const STORE_KEY = `${hunt.storagePrefix}-solved`;
const ANSWERS_KEY = `${hunt.storagePrefix}-answers`;
const TOKEN_KEY = `${hunt.storagePrefix}-token`;
const HANDLE_KEY = `${hunt.storagePrefix}-handle`;
const OPEN_KEY = `${hunt.storagePrefix}-open`;
const CLAIMED_KEY = `${hunt.storagePrefix}-claimed`;

/**
 * Solved challenges live in localStorage until someone puts a handle on them,
 * so the leaderboard undercounts by construction. This lets any page ask
 * "does this browser have points nobody has claimed yet" and nag accordingly.
 */
export function readProgress(): {
  solved: number;
  points: number;
  unclaimed: number;
} {
  const empty = { solved: 0, points: 0, unclaimed: 0 };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const ids: string[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(ids)) return empty;
    const points = pointsFor(ids);
    const claimed = Number(localStorage.getItem(CLAIMED_KEY) ?? 0) || 0;
    return { solved: ids.length, points, unclaimed: Math.max(0, points - claimed) };
  } catch {
    return empty;
  }
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(s),
  );
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const TONES: Record<NonNullable<Banner["tone"]>, { box: string; title: string; text: string }> = {
  amber: { box: "border-amber-600/70 bg-amber-950/30", title: "text-amber-200", text: "text-amber-400/90" },
  rose: { box: "border-rose-600/70 bg-rose-950/30", title: "text-rose-200", text: "text-rose-300/90" },
  cyan: { box: "border-cyan-400/70 bg-cyan-950/20", title: "text-cyan-200", text: "text-cyan-200/90" },
  emerald: { box: "border-emerald-600/70 bg-emerald-950/30", title: "text-emerald-200", text: "text-emerald-300/90" },
  violet: { box: "border-violet-400/70 bg-violet-950/20", title: "text-violet-200", text: "text-violet-200/90" },
  fuchsia: { box: "border-fuchsia-500/70 bg-fuchsia-950/20", title: "text-fuchsia-200", text: "text-fuchsia-200/90" },
};

function WaveBanner({ title, text, tone = "amber", pcaps }: Banner) {
  const t = TONES[tone];
  return (
    <li className={`border p-3 ${t.box}`}>
      <p className={`text-xs font-bold uppercase tracking-widest ${t.title}`}>{title}</p>
      {text.map((p) => (
        <p key={p} className={`mt-1 text-[11px] leading-relaxed ${t.text}`}>
          <RichText text={p} />
        </p>
      ))}
      {pcaps && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {event.pcaps.map((p) => (
            <li key={p.name}>
              <a
                href={`/api/pcaps/${p.name}`}
                download
                className="text-amber-300 underline decoration-amber-700 hover:text-amber-100"
              >
                {p.name}
              </a>{" "}
              <span className="text-amber-700">{fmtBytes(p.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** A capture named in a question is a link to it. */
function linkPcaps(text: string) {
  return text.split(/([a-z-]+\.pcap)/g).map((part, i) =>
    event.pcaps.some((p) => p.name === part) ? (
      <a
        key={i}
        href={`/api/pcaps/${part}`}
        download
        className="font-bold text-amber-400 underline decoration-dotted hover:text-amber-200"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

async function solvePow(challenge: string, difficulty: number): Promise<string> {
  let nonce = 0;
  const encoder = new TextEncoder();
  while (true) {
    const nonceStr = nonce.toString();
    const hash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(challenge + nonceStr)),
    );
    let zeroBits = 0;
    for (const byte of hash) {
      if (byte === 0) {
        zeroBits += 8;
      } else {
        for (let i = 7; i >= 0; i--) {
          if ((byte & (1 << i)) === 0) zeroBits++;
          else break;
        }
        break;
      }
    }
    if (zeroBits >= difficulty) return nonceStr;
    nonce++;
    if (nonce % 10000 === 0) await new Promise((r) => setTimeout(r, 0));
  }
}

/** Proves that a handle on the board is this browser's. */
function playerToken(): string {
  let t = localStorage.getItem(TOKEN_KEY);
  if (!t) {
    t = crypto.randomUUID();
    localStorage.setItem(TOKEN_KEY, t);
  }
  return t;
}

type Leader = { handle: string; points: number; solved: number; ts: string };

export default function HuntChallenges() {
  const [solved, setSolved] = useState<Set<string>>(new Set());
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [wrong, setWrong] = useState<Record<string, boolean>>({});
  const [openHints, setOpenHints] = useState<Set<string>>(new Set());
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [players, setPlayers] = useState(0);
  const [solveCounts, setSolveCounts] = useState<Record<string, number>>({});
  const [handle, setHandle] = useState("");
  const [submitState, setSubmitState] = useState<
    "idle" | "working" | "done" | "error"
  >("idle");
  const [submitMsg, setSubmitMsg] = useState("");
  const [openPanel, setOpenPanel] = useState(false);
  const [boardOpen, setBoardOpen] = useState<ReadonlySet<number>>(() => openWaves([]));
  const [showAllLeaders, setShowAllLeaders] = useState(false);
  const [claimed, setClaimed] = useState(0);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) setSolved(new Set(JSON.parse(raw)));
      setAnswers(JSON.parse(localStorage.getItem(ANSWERS_KEY) ?? "{}"));
      const h = localStorage.getItem(HANDLE_KEY);
      if (h) setHandle(h);
      if (localStorage.getItem(OPEN_KEY) === "1") setOpenPanel(true);
      setClaimed(Number(localStorage.getItem(CLAIMED_KEY) ?? 0) || 0);
    } catch {}
    if (new URLSearchParams(window.location.search).get("play") === "1") {
      setOpenPanel(true);
    }
    void loadLeaders();
  }, []);

  const loadLeaders = async () => {
    try {
      const res = await fetch("/api/hunt/leaderboard", {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      const data = await res.json();
      setLeaders(data.top ?? []);
      setPlayers(data.players ?? 0);
      setSolveCounts(data.challenge_solves ?? {});
      if (Array.isArray(data.open_waves)) setBoardOpen(new Set(data.open_waves));
    } catch {}
  };

  const check = useCallback(
    async (c: Challenge) => {
      const guess = normalizeAnswer(inputs[c.id] ?? "");
      if (!guess) return;
      const h = await sha256Hex(guess);
      if (c.hashes.includes(h)) {
        const next = new Set(solved);
        next.add(c.id);
        const given = { ...answers, [c.id]: guess };
        setSolved(next);
        setAnswers(given);
        setWrong((w) => ({ ...w, [c.id]: false }));
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify([...next]));
          localStorage.setItem(ANSWERS_KEY, JSON.stringify(given));
        } catch {}
      } else {
        setWrong((w) => ({ ...w, [c.id]: true }));
      }
    },
    [answers, inputs, solved],
  );

  const open = WAVES.filter((w) => boardOpen.has(w.n) || opens(w, solved));
  const openIds = open.flatMap((w) => w.challenges.map((c) => c.id));
  const visible = openIds.length;
  const visiblePoints = pointsFor(openIds);
  const score = pointsFor(openIds.filter((id) => solved.has(id)));
  const unclaimed = Math.max(0, score - claimed);
  // Solved in an older version of this page, which kept the tick but not the answer.
  const retype = openIds.filter((id) => solved.has(id) && !answers[id]);

  const submitScore = useCallback(async () => {
    if (!handle.trim() || solved.size === 0) {
      setSubmitMsg("Solve something and pick a handle first.");
      setSubmitState("error");
      return;
    }
    setSubmitState("working");
    setSubmitMsg("solving proof-of-work…");
    try {
      localStorage.setItem(HANDLE_KEY, handle);
    } catch {}
    try {
      const pow = await (await fetch("/api/pow-challenge")).json();
      const nonce = await solvePow(pow.challenge, pow.difficulty);
      setSubmitMsg("submitting…");
      const res = await fetch("/api/hunt/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          handle,
          answers,
          token: playerToken(),
          powChallenge: pow.challenge,
          powNonce: nonce,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSubmitState("error");
        setSubmitMsg(data.error ?? "Submission failed.");
        return;
      }
      setSubmitState("done");
      setSubmitMsg(`On the board with ${data.points} points.`);
      setClaimed(data.points ?? 0);
      try {
        localStorage.setItem(CLAIMED_KEY, String(data.points ?? 0));
      } catch {}
      void loadLeaders();
    } catch {
      setSubmitState("error");
      setSubmitMsg("Network hiccup. Try again.");
    }
  }, [answers, handle, solved]);

  const tierColor = (t: Challenge["tier"]) =>
    t === "easy"
      ? "text-emerald-500"
      : t === "medium"
        ? "text-amber-400"
        : "text-red-400";

  const toggle = () => {
    setOpenPanel((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? "0" : "1");
      } catch {}
      return !v;
    });
  };

  return (
    <div className="mb-4 border border-emerald-800/60 bg-emerald-950/20">
      <button
        onClick={toggle}
        className="flex w-full flex-wrap items-baseline justify-between gap-2 px-3 py-2 text-left hover:bg-emerald-950/40"
      >
        <span className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">
          🏴 Hunt challenges{" "}
          <span className="font-normal normal-case tracking-normal text-emerald-600">
            {openPanel ? "· hide" : "· a scavenger hunt in the logs, tap to play"}
          </span>
        </span>
        <span className="text-xs tabular-nums text-emerald-400">
          {solved.size}/{visible} solved ·{" "}
          <span className="font-bold text-emerald-200">{score}</span>/
          {visiblePoints} pts
          {unclaimed > 0 && (
            <span className="font-bold text-amber-300">
              {" "}
              · {unclaimed} unclaimed
            </span>
          )}
          {leaders.length > 0 &&
            ` · top: ${leaders
              .filter((l) => l.points === leaders[0].points)
              .map((l) => l.handle)
              .join(", ")} ${leaders[0].points}`}
        </span>
      </button>
      {openPanel && (
        <div className="border-t border-emerald-900/50 p-3">
      {unclaimed > 0 && (
        <div className="mb-3 border border-amber-500/70 bg-amber-950/40 p-3">
          <p className="text-xs font-bold uppercase tracking-widest text-amber-200">
            ⚑ {unclaimed} points solved and unclaimed
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-amber-400/90">
            Everything you have solved lives in this browser and nowhere else.
            Close the tab, clear your cache, or wander off to a talk without
            claiming, and the board will never know you were here. Put a handle
            on it. Takes one click and a two-second proof-of-work.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="handle"
              maxLength={40}
              className="w-40 border border-amber-700/70 bg-black/40 px-2 py-1.5 text-xs text-amber-100 placeholder-amber-800 outline-none focus:border-amber-400"
            />
            <button
              onClick={() => void submitScore()}
              disabled={submitState === "working"}
              className="border border-amber-500 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-amber-100 hover:border-amber-300 disabled:opacity-50"
            >
              {submitState === "working"
                ? "working…"
                : `claim ${unclaimed} points`}
            </button>
            {submitMsg && (
              <span
                className={
                  "text-[11px] " +
                  (submitState === "error" ? "text-red-400" : "text-amber-300")
                }
              >
                {submitMsg}
              </span>
            )}
          </div>
        </div>
      )}
      {solved.size > 0 && score === visiblePoints && (
        <p className="mb-3 border border-emerald-500/70 bg-emerald-950/60 p-3 text-center text-sm font-bold text-emerald-200 [text-shadow:0_0_8px_rgba(52,211,153,0.6)]">
          <RichText text={hunt.cleared} />
        </p>
      )}
      {WAVES.filter((w) => !boardOpen.has(w.n) && opens(w, solved)).map((w) => (
        <p
          key={w.n}
          className="mb-3 border border-amber-500/70 bg-amber-950/40 p-3 text-center text-xs font-bold text-amber-200"
        >
          🔓 You opened wave {w.n}: {w.challenges.length} more challenges below. Submit your score
          and it opens for everyone.
        </p>
      ))}
      {hunt.intro.map((p) => (
        <p key={p} className="mb-3 text-xs text-emerald-600">
          <RichText text={p} className="text-amber-500/90" />
        </p>
      ))}
      <ul className="space-y-3">
        {open.flatMap((w) => w.challenges.map((c, i) => {
          const done = solved.has(c.id);
          const banner = w.banners?.[c.id];
          return (
            <Fragment key={c.id}>
            {i === 0 && w.built && (
              <li className="border border-emerald-800/50 bg-black/40 px-3 py-1.5 text-[11px] leading-relaxed text-emerald-500">
                ⏱ <span className="font-bold text-emerald-300">Wave {w.n}</span> built {w.built}.
                Every answer is in the logs at or before this moment, so there is no reason to
                search a day file newer than this.
              </li>
            )}
            {banner && <WaveBanner {...banner} />}
            <li
              className={
                "border p-3 " +
                (done
                  ? "border-emerald-600/70 bg-emerald-950/40"
                  : "border-emerald-900/60 bg-emerald-950/20")
              }
            >
              <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs">
                <span
                  className={
                    "font-bold uppercase tracking-widest " + tierColor(c.tier)
                  }
                >
                  {c.tier} · {c.points} pts
                </span>
                <span className="text-emerald-800">
                  {(solveCounts[c.id] ?? 0) === 0
                    ? "unsolved on the board"
                    : `solved by ${solveCounts[c.id]}`}
                </span>
                {done && (
                  <span className="font-bold text-emerald-300">
                    ✓ solved{!answers[c.id] && ", type it once more to claim it"}
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-emerald-300">
                {linkPcaps(c.prompt)}
              </p>
              {(!done || !answers[c.id]) && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input
                    value={inputs[c.id] ?? ""}
                    onChange={(e) =>
                      setInputs((v) => ({ ...v, [c.id]: e.target.value }))
                    }
                    onKeyDown={(e) => e.key === "Enter" && void check(c)}
                    placeholder="answer"
                    className="w-56 border border-emerald-800/70 bg-black/40 px-2 py-1.5 text-xs text-emerald-200 placeholder-emerald-800 outline-none focus:border-emerald-500"
                  />
                  <button
                    onClick={() => void check(c)}
                    className="border border-emerald-700 px-3 py-1.5 text-[10px] uppercase tracking-widest text-emerald-300 hover:border-emerald-400"
                  >
                    check
                  </button>
                  <button
                    onClick={() =>
                      setOpenHints((s) => {
                        const n = new Set(s);
                        if (n.has(c.id)) n.delete(c.id);
                        else n.add(c.id);
                        return n;
                      })
                    }
                    className="text-[10px] uppercase tracking-widest text-emerald-700 hover:text-emerald-500"
                  >
                    hint
                  </button>
                  {wrong[c.id] && (
                    <span className="text-xs text-red-400">
                      nope. hunt harder.
                    </span>
                  )}
                </div>
              )}
              {!done && openHints.has(c.id) && (
                <p className="mt-1 text-[11px] text-emerald-600">{c.hint}</p>
              )}
            </li>
            </Fragment>
          );
        }))}
        {WAVES.filter((w) => !open.includes(w)).map((w) => (
          <li key={w.n} className="border border-amber-800/60 bg-amber-950/20 p-3 text-xs text-amber-300/90">
            <span className="font-bold uppercase tracking-widest text-amber-400">
              🔒 Wave {w.n} · {w.challenges.length} more challenges ·{" "}
              {pointsFor(w.challenges.map((c) => c.id))} pts
            </span>{" "}
            Locked until someone on the board clears everything up to wave {w.opensAfterWave}. The
            moment one hunter does, it opens for everyone.
          </li>
        ))}
      </ul>

      <div className="mt-5 grid gap-6 md:grid-cols-2">
        <div>
          <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
            claim your points
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="handle"
              maxLength={40}
              className="w-40 border border-emerald-800/70 bg-black/40 px-2 py-1.5 text-xs text-emerald-200 placeholder-emerald-800 outline-none focus:border-emerald-500"
            />
            <button
              onClick={() => void submitScore()}
              disabled={submitState === "working"}
              className="border border-emerald-600 px-3 py-1.5 text-[10px] uppercase tracking-widest text-emerald-200 hover:border-emerald-400 disabled:opacity-50"
            >
              {submitState === "working" ? "working…" : "submit to leaderboard"}
            </button>
          </div>
          {submitMsg && (
            <p
              className={
                "mt-1 text-[11px] " +
                (submitState === "error" ? "text-red-400" : "text-emerald-500")
              }
            >
              {submitMsg}
            </p>
          )}
          <p className="mt-2 text-[11px] text-emerald-700">
            Submitting burns a ~2s proof-of-work, and the server checks every
            answer again. The handle belongs to this browser from then on.
            {retype.length > 0 &&
              ` ${retype.length} of yours were solved before this page kept answers. Type those once more to claim them.`}
          </p>
        </div>
        <div>
          <p className="mb-1 text-[10px] uppercase tracking-widest text-emerald-600">
            leaderboard{players > 0 && ` · ${players} hunters`}
          </p>
          {leaders.length === 0 ? (
            <p className="text-xs text-emerald-700">
              Nobody yet. First name on the board is free real estate.
            </p>
          ) : (
            <ol className="space-y-1 text-xs tabular-nums">
              {(showAllLeaders ? leaders : leaders.slice(0, 10)).map((l) => (
                <li key={l.handle} className="flex items-center gap-2">
                  <span className="w-7 text-emerald-700">
                    {leaders.filter((o) => o.points > l.points).length + 1}
                    {leaders.filter((o) => o.points === l.points).length > 1 &&
                      "="}
                    .
                  </span>
                  <span className="flex-1 truncate text-emerald-200">
                    {l.handle}
                  </span>
                  <span className="text-emerald-400">{l.points} pts</span>
                  <span className="w-14 text-right text-emerald-700">
                    {l.solved}/{visible}
                  </span>
                </li>
              ))}
              {leaders.length > 10 && (
                <li>
                  <button
                    onClick={() => setShowAllLeaders((v) => !v)}
                    className="mt-1 text-[10px] uppercase tracking-widest text-emerald-600 hover:text-emerald-400"
                  >
                    {showAllLeaders
                      ? "· show top 10"
                      : `· show all ${leaders.length} hunters`}
                  </button>
                </li>
              )}
            </ol>
          )}
        </div>
      </div>
        </div>
      )}
    </div>
  );
}
