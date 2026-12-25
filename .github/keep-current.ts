/**
 * Brings package.json and bun.lock up to date inside the ranges package.json allows.
 * It only resolves versions, so no package's code runs here. Major versions are left
 * to a person and listed in the run's summary. See .github/workflows/keep-current.yml.
 */
import { $ } from "bun";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

type Advisory = { severity: string; title: string; url: string };
const DAY = 24 * 60 * 60 * 1000;
const BUN_WAIT_DAYS = 7;

const audit = async (): Promise<Record<string, Advisory[]>> => {
  const run = await $`bun audit --json`.nothrow().quiet();
  // An audit that could not reach the registry must not look like a clean one.
  return JSON.parse(run.stdout.toString() || "null") ?? Promise.reject(new Error(`bun audit gave no answer: ${run.stderr}`));
};
const list = (flaws: Record<string, Advisory[]>) =>
  Object.entries(flaws).flatMap(([name, all]) => all.map((a) => `- ${name} (${a.severity}): ${a.title} ${a.url}`)).join("\n");
const out = (file: string | undefined, text: string) => (file ? appendFileSync(file, text + "\n") : console.log(text));

const before = await audit();
const flawed = Object.keys(before);
const everything = process.env.EVERYTHING === "true";

if (everything || flawed.length) {
  await $`bun update --lockfile-only`;
  const stuck = Object.keys(await audit());
  if (stuck.length) {
    // The fix is younger than the waiting period in bunfig.toml: let these packages skip it.
    const config = `${process.env.RUNNER_TEMP ?? "/tmp"}/bunfig.toml`;
    writeFileSync(config, `[install]\nminimumReleaseAge = 259200\nminimumReleaseAgeExcludes = ${JSON.stringify(["@types/bun", "typescript", ...stuck])}\n`);
    await $`bun update --lockfile-only --config=${config}`;
  }
}

if (everything) {
  const { time } = (await (await fetch("https://registry.npmjs.org/bun")).json()) as { time: Record<string, string> };
  const settled = Object.keys(time)
    .filter((v) => /^1\.\d+\.\d+$/.test(v) && Date.now() - Date.parse(time[v]) > BUN_WAIT_DAYS * DAY)
    .sort(Bun.semver.order);
  const version = settled.at(-1)!;
  const manifest = readFileSync("package.json", "utf8");
  const next = manifest
    .replace(/"packageManager": "bun@[^"]+"/, `"packageManager": "bun@${version}"`)
    .replace(/"@types\/bun": "[^"]+"/, `"@types/bun": "${version}"`);
  if (next !== manifest) {
    writeFileSync("package.json", next);
    await $`bun install --lockfile-only`;
  }
}

const after = await audit();
const left = list(after);
const changed = (await $`git status --porcelain -- package.json bun.lock`.text()).trim() !== "";
const fixed = list(Object.fromEntries(Object.entries(before).filter(([name]) => !after[name])));
out(process.env.GITHUB_OUTPUT, `changed=${changed}\nflaws=${Object.keys(after).join(" ")}`);
out(
  process.env.GITHUB_STEP_SUMMARY,
  [`## Known flaws\n${left || "None."}`, fixed && `## Fixed by this update\n${fixed}`, `## Newer major versions, for a person to decide\n\`\`\`\n${await $`bun outdated`.nothrow().text()}\`\`\``].filter(Boolean).join("\n\n"),
);
