/**
 * One hunt in its own process. The live server starts one per request, so a
 * pattern that never finishes stalls this process and not the site.
 */
import { LOG_DIR } from "../lib/paths";
import { hunt } from "./engine";
import { fileSource } from "./files";

console.log(JSON.stringify(await hunt(fileSource(LOG_DIR), JSON.parse(process.argv[2] ?? "{}"))));
