import { describe, expect, it } from "vitest";
import { explain, factors, score, compareRanked, WEIGHTS } from "../src/social/ranking";
import { can, canAssignRole, outranks, type MemberState } from "../src/social/communityPermissions";
import { decodeCursor, encodeCursor, Q } from "../src/social/sql";
import { sniffImage } from "../src/social/media";
import { allows, type Relationship } from "../src/social/graph";
import { visibleTo, communityVisibleSql } from "../src/social/visibility";
import { extractMentions, extractTags } from "../src/routes/social/posts";

const H = 3_600_000;
const base = { reaction_count: 0, comment_count: 0, share_count: 0, isFriend: false, isFollowing: false, sharesCommunity: false, inMyCommunity: false, interestMatch: false };

describe("ranking formula (documented, no ML)", () => {
  it("weights sum to 1", () => expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10));
  it("recency = exp(-age_h/24)", () => {
    expect(factors({ ...base, created_at: 0 }, 24 * H).recency).toBeCloseTo(Math.exp(-1), 10);
    expect(factors({ ...base, created_at: 0 }, 0).recency).toBe(1);
  });
  it("relationship tiers 1 / 0.7 / 0.4 / 0", () => {
    expect(factors({ ...base, created_at: 0, isFriend: true }, 0).relationship).toBe(1);
    expect(factors({ ...base, created_at: 0, isFollowing: true }, 0).relationship).toBe(0.7);
    expect(factors({ ...base, created_at: 0, sharesCommunity: true }, 0).relationship).toBe(0.4);
    expect(factors({ ...base, created_at: 0 }, 0).relationship).toBe(0);
  });
  it("engagement = min(1, log10(1+r+2c+3s)/3)", () => {
    expect(factors({ ...base, created_at: 0, reaction_count: 9 }, 0).engagement).toBeCloseTo(1 / 3, 10);
    expect(factors({ ...base, created_at: 0, reaction_count: 10_000 }, 0).engagement).toBe(1);
    expect(factors({ ...base, created_at: 0, comment_count: 2, share_count: 1 }, 0).engagement).toBeCloseTo(Math.log10(8) / 3, 10);
  });
  it("full score matches hand calculation", () => {
    const p = { ...base, created_at: 0, isFollowing: true, reaction_count: 9, inMyCommunity: true };
    const expected = 0.45 * Math.exp(-0.5) + 0.25 * 0.7 + 0.15 * (1 / 3) + 0.1 * 1 + 0;
    expect(score(p, 12 * H)).toBeCloseTo(expected, 10);
  });
  it("a 12 h-old friend post beats a 1 h-old stranger post, but a 2-day-old one doesn't (recency decays)", () => {
    const friend12h = { ...base, created_at: 36 * H, isFriend: true };
    const friend48h = { ...base, created_at: 0, isFriend: true };
    const stranger1h = { ...base, created_at: 47 * H };
    expect(score(friend12h, 48 * H)).toBeGreaterThan(score(stranger1h, 48 * H)); // 0.523 > 0.431
    expect(score(friend48h, 48 * H)).toBeLessThan(score(stranger1h, 48 * H)); //   0.311 < 0.431
    expect(explain(friend48h, 48 * H)).toBe("Your friend posted this");
    expect(explain(stranger1h, 48 * H)).toBe("New post");
  });
  it("stable ordering by (score desc, id desc)", () => {
    const xs = [{ score: 1, id: "a" }, { score: 2, id: "b" }, { score: 1, id: "c" }].sort(compareRanked);
    expect(xs.map((x) => x.id)).toEqual(["b", "c", "a"]);
  });
});

describe("community permission matrix (4 roles × every action)", () => {
  const m = (role: MemberState["role"], suspended_until: number | null = null): MemberState => ({ role, suspended_until });
  const table: Record<string, [boolean, boolean, boolean, boolean]> = {
    // owner, admin, moderator, member
    edit: [true, true, false, false],
    delete: [true, false, false, false],
    transfer: [true, false, false, false],
    manage_roles: [true, true, false, false],
    manage_channels: [true, true, false, false],
    approve_joins: [true, true, true, false],
    moderate: [true, true, true, false],
    suspend: [true, true, true, false],
    ban: [true, true, false, false],
    post: [true, true, true, true],
  };
  for (const [action, expected] of Object.entries(table))
    it(action, () => expect((["owner", "admin", "moderator", "member"] as const).map((r) => can(m(r), action as never))).toEqual(expected));
  it("members invite only when allowed", () => {
    expect(can(m("member"), "invite")).toBe(false);
    expect(can(m("member"), "invite", { membersCanInvite: true })).toBe(true);
    expect(can(m("moderator"), "invite")).toBe(true);
  });
  it("suspended member cannot post until expiry", () => {
    expect(can(m("member", 2000), "post", { now: 1000 })).toBe(false);
    expect(can(m("member", 2000), "post", { now: 3000 })).toBe(true);
  });
  it("non-member can do nothing", () => expect(can(null, "post")).toBe(false));
  it("role assignment rules", () => {
    expect(canAssignRole(m("owner"), m("member"), "admin")).toBe(true);
    expect(canAssignRole(m("admin"), m("member"), "moderator")).toBe(true);
    expect(canAssignRole(m("admin"), m("member"), "admin")).toBe(false);
    expect(canAssignRole(m("admin"), m("admin"), "member")).toBe(false);
    expect(canAssignRole(m("moderator"), m("member"), "moderator")).toBe(false);
    expect(canAssignRole(m("owner"), m("admin"), "owner")).toBe(false);
    expect(outranks(m("moderator"), m("member"))).toBe(true);
    expect(outranks(m("moderator"), m("moderator"))).toBe(false);
  });
});

describe("privacy allows()", () => {
  const rel = (o: Partial<Relationship>): Relationship => ({ self: false, following: false, follow_pending: false, followed_by: false, friends: false, friend_request_sent: null, friend_request_received: null, blocked_by_me: false, blocked_me: false, ...o });
  it("matrix", () => {
    expect(allows("everyone", rel({}))).toBe(true);
    expect(allows("followers", rel({}))).toBe(false);
    expect(allows("followers", rel({ following: true }))).toBe(true);
    expect(allows("followers", rel({ friends: true }))).toBe(true);
    expect(allows("friends", rel({ following: true }))).toBe(false);
    expect(allows("nobody", rel({ friends: true }))).toBe(false);
    expect(allows("nobody", rel({ self: true }))).toBe(true);
  });
  it("blocking beats everything", () => {
    expect(allows("everyone", rel({ blocked_me: true }))).toBe(false);
    expect(allows("everyone", rel({ blocked_by_me: true, friends: true }))).toBe(false);
  });
});

describe("text parsing", () => {
  it("hashtags: unicode, lowercase, dedup", () => expect(extractTags("Hi #Seoul #서울 #seoul and #a_b!")).toEqual(["seoul", "서울", "a_b"]));
  it("mentions: not emails", () => expect(extractMentions("hey @mina_k, mail me at bob@example.com @Joon.lee")).toEqual(["mina_k", "joon.lee"]));
});

describe("cursor + params", () => {
  it("round trips", () => expect(decodeCursor(encodeCursor({ t: 123, id: "x" }))).toEqual({ t: 123, id: "x" }));
  it("garbage → null", () => expect(decodeCursor("%%%")).toBeNull());
  it("Q keeps bind order", () => {
    const q = new Q();
    const s = `a=${q.p(1)} AND b IN ${q.list([2, 3])} AND c=${q.p(4)}`;
    expect(s).toBe("a=? AND b IN (?,?) AND c=?");
    expect(q.binds).toEqual([1, 2, 3, 4]);
    expect(new Q().list([])).toBe("(NULL)");
  });
});

describe("upload validation: magic bytes", () => {
  const bytes = (...b: number[]) => new Uint8Array([...b, ...new Array(16).fill(0)]).buffer;
  it("recognises real images", () => {
    expect(sniffImage(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffImage(bytes(0x89, 0x50, 0x4e, 0x47))).toBe("image/png");
    expect(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]).buffer)).toBe("image/webp");
  });
  it("rejects HTML/scripts posing as images", () => {
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>").buffer)).toBeNull();
    expect(sniffImage(new TextEncoder().encode("GIF89a....").buffer)).toBeNull();
  });
});

describe("visibility SQL hygiene", () => {
  it("inner subqueries only use vis_-prefixed aliases (no shadowing of caller aliases like co/p/cm)", () => {
    const sql = visibleTo(new Q(), "viewer", "p") + communityVisibleSql(new Q(), "viewer", "co.id");
    const aliases = [...sql.matchAll(/FROM (\w+) (\w+) WHERE/g)].map((m) => m[2]);
    expect(aliases.length).toBeGreaterThan(5);
    expect(aliases.every((a) => a.startsWith("vis_"))).toBe(true);
  });
  it("bind count matches placeholder count", () => {
    const q = new Q();
    const sql = visibleTo(q, "viewer", "p");
    expect((sql.match(/\?/g) ?? []).length).toBe(q.binds.length);
  });
});

import { buildIcs, googleCalendarUrl, isValidTimeZone, rsvpOutcome, validateVote } from "../src/social/rich";

describe("events: ics, timezones, capacity", () => {
  const ev = { id: "e1", title: "Study, group; #1", description: "line1\nline2", starts_at: "2026-12-01T10:00:00.000Z", ends_at: "2026-12-01T12:00:00.000Z", timezone: "Asia/Seoul", venue: "Room 3", meeting_url: null };
  it("ics uses UTC, escapes text, CRLF line endings", () => {
    const ics = buildIcs(ev, new Date("2026-11-01T00:00:00Z"));
    expect(ics).toContain("DTSTART:20261201T100000Z");
    expect(ics).toContain("DTEND:20261201T120000Z");
    expect(ics).toContain(String.raw`SUMMARY:Study\, group\; #1`);
    expect(ics).toContain(String.raw`line1\nline2`);
    expect(ics.split("\r\n")[0]).toBe("BEGIN:VCALENDAR");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
  it("19:00 in Seoul is 05:00 in New York (EST) for the same UTC instant", () => {
    const d = new Date(ev.starts_at);
    const fmt = (tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
    expect(fmt("Asia/Seoul")).toBe("19:00");
    expect(fmt("America/New_York")).toBe("05:00");
  });
  it("google calendar link", () => expect(googleCalendarUrl(ev)).toContain("dates=20261201T100000Z%2F20261201T120000Z"));
  it("validates IANA zones", () => {
    expect(isValidTimeZone("Asia/Seoul")).toBe(true);
    expect(isValidTimeZone("Mars/Base")).toBe(false);
  });
  it("capacity → waitlist", () => {
    expect(rsvpOutcome("going", 2, 1, false)).toBe("going");
    expect(rsvpOutcome("going", 2, 2, false)).toBe("waitlist");
    expect(rsvpOutcome("going", 2, 2, true)).toBe("going");
    expect(rsvpOutcome("interested", 2, 2, false)).toBe("interested");
    expect(rsvpOutcome("going", null, 999, false)).toBe("going");
  });
});

describe("polls", () => {
  it("single vs multi choice", () => {
    expect(validateVote(["a"], ["a", "b"], false)).toBeNull();
    expect(validateVote(["a", "b"], ["a", "b"], false)).toBe("single_choice");
    expect(validateVote(["a", "b"], ["a", "b"], true)).toBeNull();
    expect(validateVote(["a", "a"], ["a", "b"], false)).toBeNull();
    expect(validateVote(["x"], ["a", "b"], true)).toBe("invalid_option");
    expect(validateVote([], ["a"], true)).toBe("no_options");
  });
});
