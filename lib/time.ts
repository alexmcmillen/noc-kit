import { event } from "../event/config";

const dayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: event.timeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const partsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: event.timeZone,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

/** "2030-05-18", the date on a wall calendar at the venue. */
export function venueDate(ts: number): string {
  return dayFmt.format(ts);
}

/** Venue time minus UTC, in ms, at that moment. Negative west of Greenwich. */
export function venueOffsetMs(ts: number): number {
  const p: Record<string, number> = {};
  for (const { type, value } of partsFmt.formatToParts(ts))
    if (type !== "literal") p[type] = Number(value);
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return local - Math.floor(ts / 1000) * 1000;
}

/** UTC time of the venue's most recent midnight. */
export function venueMidnight(ts: number): number {
  const local = ts + venueOffsetMs(ts);
  const midnight = Math.floor(local / 86_400_000) * 86_400_000;
  // The offset at midnight can differ from the offset now on a clock change.
  const guess = midnight - venueOffsetMs(ts);
  return midnight - venueOffsetMs(guess);
}

/** "UTC-4", as it stood when the conference opened. */
export function venueUtcLabel(): string {
  const h = venueOffsetMs(Date.parse(event.startsAt)) / 3_600_000;
  return h === 0 ? "UTC" : `UTC${h > 0 ? "+" : "-"}${Math.abs(h)}`;
}
