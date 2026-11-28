/** Pure helpers for events and polls (unit-tested). */

const icsDate = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** RFC 5545 fold: lines ≤ 75 octets (approximated by chars), continuation lines start with a space. */
function fold(line: string): string {
  const out: string[] = [];
  for (let i = 0; i < line.length; i += 73) out.push((i ? " " : "") + line.slice(i, i + 73));
  return out.join("\r\n");
}

export interface IcsEvent {
  id: string;
  title: string;
  description: string;
  starts_at: string; // UTC ISO
  ends_at: string;
  timezone: string;
  venue: string | null;
  meeting_url: string | null;
}

export function buildIcs(e: IcsEvent, now = new Date()): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//NEXORA//Events//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${e.id}@nexora`,
    `DTSTAMP:${icsDate(now.toISOString())}`,
    `DTSTART:${icsDate(e.starts_at)}`,
    `DTEND:${icsDate(e.ends_at)}`,
    `SUMMARY:${icsEscape(e.title)}`,
    `DESCRIPTION:${icsEscape(e.description + (e.meeting_url ? `\nJoin: ${e.meeting_url}` : "") + `\n(Organizer time zone: ${e.timezone})`)}`,
    ...(e.venue || e.meeting_url ? [`LOCATION:${icsEscape(e.venue || e.meeting_url || "")}`] : []),
    ...(e.meeting_url ? [`URL:${e.meeting_url}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

export function googleCalendarUrl(e: IcsEvent): string {
  const p = new URLSearchParams({
    action: "TEMPLATE",
    text: e.title,
    dates: `${icsDate(e.starts_at)}/${icsDate(e.ends_at)}`,
    details: e.description,
    location: e.venue || e.meeting_url || "",
    ctz: e.timezone,
  });
  return `https://calendar.google.com/calendar/render?${p}`;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Capacity rule: "going" beyond capacity goes to the waitlist. */
export function rsvpOutcome(requested: "going" | "interested" | "not_going", capacity: number | null, goingCount: number, alreadyGoing: boolean) {
  if (requested !== "going" || alreadyGoing || capacity === null) return requested;
  return goingCount >= capacity ? "waitlist" : "going";
}

/** Poll vote validation: option ids must belong to the poll; single-choice allows exactly one. */
export function validateVote(optionIds: string[], validIds: string[], multi: boolean): string | null {
  const uniq = [...new Set(optionIds)];
  if (!uniq.length) return "no_options";
  if (!uniq.every((id) => validIds.includes(id))) return "invalid_option";
  if (!multi && uniq.length > 1) return "single_choice";
  return null;
}
