import { describe, expect, it } from "vitest";
import { formatInZone, zonedToUtc } from "./tz";

describe("event time zones", () => {
  it("19:00 in Asia/Seoul is 10:00 UTC", () => expect(zonedToUtc("2026-12-01T19:00", "Asia/Seoul")).toBe("2026-12-01T10:00:00.000Z"));
  it("the same instant shows 05:00 in New York (EST)", () =>
    expect(formatInZone("2026-12-01T10:00:00.000Z", "America/New_York", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })).toBe("05:00"));
  it("handles DST (New York summer = UTC-4)", () => expect(zonedToUtc("2026-07-04T12:00", "America/New_York")).toBe("2026-07-04T16:00:00.000Z"));
  it("UTC passthrough", () => expect(zonedToUtc("2026-01-01T00:00", "UTC")).toBe("2026-01-01T00:00:00.000Z"));
});
