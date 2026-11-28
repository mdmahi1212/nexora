/**
 * Time-zone helpers for events. Events are stored as UTC ISO + the creator's IANA zone; this converts a
 * wall-clock time typed in some zone ("2026-12-01T19:00" in Asia/Seoul) to the UTC instant, without libraries.
 */
function offsetMinutes(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return (asUtc - utcMs) / 60_000;
}

/** "YYYY-MM-DDTHH:mm" interpreted in `tz` → UTC ISO string. Handles DST by re-checking the offset. */
export function zonedToUtc(local: string, tz: string): string {
  const [d, t] = local.split("T");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  const guess = Date.UTC(y, mo - 1, da, h, mi);
  let utc = guess - offsetMinutes(guess, tz) * 60_000;
  utc = guess - offsetMinutes(utc, tz) * 60_000;
  return new Date(utc).toISOString();
}

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function formatInZone(iso: string, tz: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) {
  return new Intl.DateTimeFormat(undefined, { ...opts, timeZone: tz }).format(new Date(iso));
}
