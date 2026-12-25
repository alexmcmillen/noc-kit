import { join, resolve } from "node:path";

/** Repo root. */
export const ROOT = resolve(import.meta.dir, "..");
/** Everything the NOC box writes. Never committed. */
export const DATA_DIR = resolve(process.env.NOC_DATA ?? join(ROOT, "data"));
/** Daily log files. Apart from DATA_DIR so an archive build keeps its own state. */
export const LOG_DIR = resolve(process.env.NOC_LOGS ?? join(DATA_DIR, "logs"));
export const dataFile = (name: string) => join(DATA_DIR, name);
export { LOG_FILE as LOG_NAME } from "./log-name";
