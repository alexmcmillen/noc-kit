import { Link } from "react-router-dom";
import { event } from "../../event/config";
import { ARCHIVE } from "../lib/mode";

/** Reference for server/api.ts. Keep the two in step. */

function Endpoint({
  method,
  path,
  children,
}: {
  method: "GET" | "POST";
  path: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-8 border border-emerald-900/50 bg-black/30 p-4">
      <h3 className="mb-2 text-sm font-bold text-emerald-200">
        <span
          className={
            method === "GET" ? "text-emerald-500" : "text-amber-500"
          }
        >
          {method}
        </span>{" "}
        {path}
      </h3>
      <div className="space-y-2 text-xs leading-relaxed text-emerald-500">
        {children}
      </div>
    </div>
  );
}

function Param({
  name,
  children,
}: {
  name: string;
  children: React.ReactNode;
}) {
  return (
    <li>
      <code className="text-emerald-300">{name}</code>{" "}
      <span className="text-emerald-600">{children}</span>
    </li>
  );
}

function Curl({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto border border-emerald-900/60 bg-black/40 p-2 text-[11px] leading-relaxed text-emerald-400">
      {children}
    </pre>
  );
}

const C = ({ children }: { children: string }) => <code className="text-emerald-300">{children}</code>;
const at = (path: string) => `${location.origin}${path}`;
const day = `fortios-${event.startsAt.slice(0, 10)}`;
const inside = `${event.insideNetworks[0]}0.10`;

export default function ApiDocs() {
  return (
    <main className="min-h-screen bg-[#050a06] font-mono text-emerald-100 selection:bg-emerald-400 selection:text-black">
      <div className="mx-auto max-w-3xl px-4 py-8">
        <header className="mb-6">
          <nav className="flex gap-4 text-xs">
            <Link to="/" className="text-emerald-600 hover:text-emerald-300">
              &larr; back to the NOC
            </Link>
            <Link to="/hunt" className="text-amber-500/80 hover:text-amber-300">
              🔎 hunt
            </Link>
            <Link to="/dataset" className="text-amber-500/80 hover:text-amber-300">
              ⬇ dataset
            </Link>
          </nav>
          <h1 className="mt-2 text-2xl font-bold uppercase tracking-[0.25em] text-emerald-300">
            <span className="text-emerald-600">## </span>API
          </h1>
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-emerald-500">
            Everything the dashboard knows, you can curl. No keys, no sign-in. All JSON, and all
            timestamps are UTC unless a field says otherwise.
            {ARCHIVE && " The conference is over, so every answer here is final."}
          </p>
        </header>

        <h2 className="mb-3 text-xs font-bold uppercase tracking-[0.2em] text-emerald-400">
          Read the network
        </h2>

        <Endpoint method="GET" path="/api/telemetry">
          <p>
            The whole dashboard in one document: throughput, attendance, history, access points,
            airspace, privacy numbers, daybook, totals.{" "}
            {ARCHIVE ? (
              <>
                <C>conference_final: true</C> marks it as the final numbers.
              </>
            ) : (
              <>
                Made again about every two minutes; <C>generated_at</C> says how fresh your copy
                is.
              </>
            )}
          </p>
          <Curl>{`curl -s ${at("/api/telemetry")} | jq '.totals'`}</Curl>
        </Endpoint>

        {event.privacy.publishLogs && (
          <>
            <Endpoint method="GET" path="/api/logs">
              <p>
                Lists the raw day files: <C>{"{ files: [{name, stem, bytes, gz}] }"}</C>
              </p>
            </Endpoint>
            <Endpoint method="GET" path="/api/logs/:name">
              <p>
                Downloads one. Range requests work, so an interrupted download can go on where it
                stopped (<C>curl -C -</C>).
              </p>
              <Curl>{`curl -s ${at("/api/logs")} | jq -r '.files[].name' | \\
  xargs -I{} curl -C - -LO ${at("/api/logs/{}")}`}</Curl>
            </Endpoint>
          </>
        )}

        {ARCHIVE ? (
          <Endpoint method="GET" path="/api/hunt">
            <p>
              Gone from the archive. The <Link to="/hunt" className="text-amber-500/90 underline">hunt page</Link>{" "}
              now searches in your browser. From a script, download the day files and use grep, it
              is faster anyway.
            </p>
            <Curl>{`curl -s ${at("/api/logs")} | jq -r '.files[].name' | xargs -I{} curl -LO ${at("/api/logs/{}")}
zgrep 'action="deny"' fortios-*`}</Curl>
          </Endpoint>
        ) : (
          <Endpoint method="GET" path="/api/hunt">
            <p>
              The search behind <Link to="/hunt" className="text-amber-500/90 underline">/hunt</Link>.
              Each request reads a bounded slice and returns a cursor, so you page through the logs
              instead of asking one request to search everything.
            </p>
            <ul className="ml-4 list-disc space-y-1">
              <Param name="q">
                the pattern. Lines are key=value, so <C>{`srcip=${event.insideNetworks[0]}`}</C> works as plain text
              </Param>
              <Param name="mode"><C>plain</C> (default) or <C>regex</C></Param>
              <Param name="not">leave out lines with this text</Param>
              <Param name="file"><C>all</C> (default) or a day, like <C>{day}</C></Param>
              <Param name="order"><C>newest</C> (default) or <C>oldest</C>. Inside a compressed day, lines come oldest first</Param>
              <Param name="limit">most matches per slice, up to 500</Param>
              <Param name="cursor">from the previous answer; keep passing it until <C>done</C></Param>
              <Param name="tail"><C>tail=1</C> starts at the end and returns only what was added since</Param>
            </ul>
            <p>
              Answer: <C>{"{ matches: [{file, text}], cursor, done, scanned_bytes, matched, total_bytes }"}</C>.
              Two searches at a time per visitor and four in all; past that you get a 429. A search
              that runs too long is stopped after 6 seconds.
            </p>
            <Curl>{`curl -s '${at("/api/hunt")}?q=action%3D%22deny%22&limit=50' | jq .`}</Curl>
          </Endpoint>
        )}

        {event.pcaps.length > 0 && (
          <Endpoint method="GET" path="/api/pcaps">
            <p>
              Lists the packet captures: <C>{"{ files: [{name, bytes, blurb}] }"}</C>. Fetch one at{" "}
              <C>/api/pcaps/:name</C>.
            </p>
            <Curl>{`curl -s ${at("/api/pcaps")} | jq -r '.files[].name' | \\
  xargs -I{} curl -LO ${at("/api/pcaps/{}")}`}</Curl>
          </Endpoint>
        )}

        <Endpoint method="GET" path="/api/dataset-stats">
          <p>
            How much of the dataset people took:{" "}
            <C>{"{ since, downloads, download_bytes, hunt_queries, hunt_bytes }"}</C>.{" "}
            {ARCHIVE ? "Counted up to the day the site became an archive, or null." : "A download that stops halfway still counts."}
          </p>
        </Endpoint>

        {event.privacy.tracker && (
          <>
            <Endpoint method="GET" path="/api/track">
              <p>
                Finds one device and returns its trail for the{" "}
                <Link to="/track" className="text-amber-500/90 underline">tracker page</Link>. One
                device per query: there is no list and no autocomplete. The raw logs hold the same trails, for anyone who reads them line by line.
              </p>
              <ul className="ml-4 list-disc space-y-1">
                <Param name="q">an inside IP, a DHCP device name, or a MAC (with or without separators)</Param>
              </ul>
              <p>
                Tried in that order: MAC, then inside IP (newest lease, with its time), then name
                (exact, then the start of a name, then any part). Several matches come back as up to 8
                candidates. A hit looks like{" "}
                <C>{"{ resolved: true, by, device: { mac, ip, name, randomized_mac, first_ts, last_ts, distinct_aps, segments[], talks[] } }"}</C>
              </p>
              <Curl>{`curl -s '${at("/api/track")}?q=${inside}' | jq '.device.segments[0]'`}</Curl>
            </Endpoint>
            <Endpoint method="GET" path="/api/track/aps">
              <p>
                Access points with their place on the floor maps:{" "}
                <C>{"{ aps: [{ sn, name, room, floor, x, y }] }"}</C>
              </p>
            </Endpoint>
          </>
        )}

        <Endpoint method="GET" path="/api/schedule-stats">
          <p>
            Devices seen in the room during each session on the schedule:{" "}
            <C>{"{ rooms, shared_rooms, events: [{title, room, start_utc, minutes, devices, peak}] }"}</C>
          </p>
        </Endpoint>

        <Endpoint method="GET" path="/api/shame">
          <p>
            The Wall of Shame / Hall of Fame: <C>{"{ entries: [{ts, tag, title, body, hunt}] }"}</C>
          </p>
        </Endpoint>

        <Endpoint method="GET" path="/api/hunt/leaderboard">
          <p>
            Scavenger hunt standings:{" "}
            <C>{"{ top: [{handle, points, solved, ts}], players, challenge_solves, open_waves }"}</C>
          </p>
        </Endpoint>

        <h2 className="mb-3 mt-8 text-xs font-bold uppercase tracking-[0.2em] text-emerald-400">
          Write (bring proof of work)
        </h2>
        <Endpoint method="POST" path="/api/hunt/score">
          <p>
            Puts a handle on the board: <C>{"{ handle, answers: {id: answer}, token, powChallenge, powNonce }"}</C>.{" "}
            <C>token</C> is a random string of at least 16 characters that you keep: the handle
            belongs to whoever has it. Get
            the challenge from <C>/api/pow-challenge</C> and find a nonce so that
            SHA-256(challenge + nonce) starts with <C>difficulty</C> zero bits, a second or two of
            CPU. The server checks every answer again and counts the points itself, so no, you
            cannot POST yourself 9000 points.
          </p>
        </Endpoint>
      </div>
    </main>
  );
}
