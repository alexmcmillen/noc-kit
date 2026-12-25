/** Settings for the scavenger hunt. The list itself is event/challenges.ts. */

export type Challenge = {
  /** Never reuse or renumber one: saved scores name them. */
  id: string;
  points: number;
  tier: "easy" | "medium" | "hard";
  prompt: string;
  hint: string;
  /** SHA-256 of each accepted answer, lower case. `bun run challenge "answer"` prints one. */
  hashes: string[];
};

export type Banner = {
  title: string;
  /** Plain text, with links written [like this](/dataset). */
  text: string[];
  tone?: "amber" | "rose" | "cyan" | "emerald" | "violet" | "fuchsia";
  /** Lists the packet captures for download. */
  pcaps?: boolean;
};

export type Wave = {
  n: number;
  /** When this wave was written. No answer is newer than that. */
  built?: string;
  /** Closed until one player has solved every challenge of waves 1 to this one. */
  opensAfterWave?: number;
  /** Shown above the challenge with that id. */
  banners?: Record<string, Banner>;
  challenges: Challenge[];
};

export type Hunt = {
  /** Start of the names under which a browser keeps its progress. */
  storagePrefix: string;
  /** Said above the list. */
  intro: string[];
  /** Said to someone who cleared everything. */
  cleared: string;
  waves: Wave[];
};
