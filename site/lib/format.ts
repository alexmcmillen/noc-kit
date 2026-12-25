import { event } from "../../event/config";

export function fmtBytes(n: number): string {
  for (const [size, unit] of [[1e12, "TB"], [1e9, "GB"], [1e6, "MB"], [1e3, "KB"]] as const)
    if (n >= size) return `${(n / size).toFixed(size === 1e12 ? 2 : 1)} ${unit}`;
  return `${n} B`;
}

export function fmtLead(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return d > 0 ? `${d}d ${h}h ${m}m` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** Venue time, wherever the reader is. */
export function venueTime(ts: number, opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" }) {
  return new Date(ts).toLocaleString("en-US", { timeZone: event.timeZone, ...opts });
}

/** "May 18-19, 2030", or "Apr 30 - May 2, 2030" across two months. */
export function eventDates(): string {
  const [a, b] = [Date.parse(event.startsAt), Date.parse(event.endsAt)];
  const month = (t: number) => venueTime(t, { month: "long" });
  const day = (t: number) => venueTime(t, { day: "numeric" });
  const year = venueTime(b, { year: "numeric" });
  if (month(a) !== month(b)) return `${month(a)} ${day(a)} - ${month(b)} ${day(b)}, ${year}`;
  return day(a) === day(b) ? `${month(a)} ${day(a)}, ${year}` : `${month(a)} ${day(a)}-${day(b)}, ${year}`;
}
