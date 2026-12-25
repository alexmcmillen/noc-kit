import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { event } from "./event/config";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** Fills index.html from the event settings, for link previews and tabs. */
const title: Plugin = {
  name: "event-title",
  transformIndexHtml: (html) =>
    html
      .replaceAll("%EVENT%", esc(event.name))
      .replaceAll("%ABOUT%", esc(`Network Operations Center of ${event.name}, ${event.venue}. Live network numbers, the raw logs, and a scavenger hunt in them.`)),
};

export default defineConfig({
  plugins: [react(), tailwindcss(), title],
  worker: { format: "es" },
  server: { proxy: { "/api/": "http://127.0.0.1:3000" } },
  build: { outDir: "dist", emptyOutDir: true },
});
