import { describe, expect, it } from "vitest";
import { backAt } from "./localTime";

// The day of the free pages ends at 00:00 UTC. The reader is told when that is by their own calendar and clock.
const RESET = "2026-12-23T00:00:00Z";
const at = (iso: string) => new Date(iso);

describe("backAt", () => {
  it("seen from Asia/Kolkata late in the evening of 22 December, it is tomorrow", () => {
    expect(backAt(RESET, at("2026-12-22T23:30:00+05:30"), "Asia/Kolkata", true)).toBe("tomorrow at 5:30 am");
  });
  it("seen from Asia/Kolkata at three in the night of 23 December, it is today", () => {
    expect(backAt(RESET, at("2026-12-23T03:00:00+05:30"), "Asia/Kolkata", true)).toBe("today at 5:30 am");
  });
  it("seen from America/Los_Angeles, it is an afternoon: the same day in the morning, the next day the evening before", () => {
    expect(backAt(RESET, at("2026-12-22T09:00:00-08:00"), "America/Los_Angeles", true)).toBe("today at 4:00 pm");
    expect(backAt(RESET, at("2026-12-21T22:00:00-08:00"), "America/Los_Angeles", true)).toBe("tomorrow at 4:00 pm");
  });
  it("a reader who uses a 24 hour clock reads one", () => {
    expect(backAt(RESET, at("2026-12-22T23:30:00+05:30"), "Asia/Kolkata", false)).toBe("tomorrow at 05:30");
    expect(backAt(RESET, at("2026-12-22T09:00:00-08:00"), "America/Los_Angeles", false)).toBe("today at 16:00");
    expect(backAt(RESET, at("2026-12-22T12:00:00Z"), "UTC", false)).toBe("tomorrow at 00:00");
  });
  it("the clock is the reader's own when nobody says which", () => {
    const own = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ?? false;
    expect(backAt(RESET, at("2026-12-22T12:00:00Z"), "UTC")).toBe(backAt(RESET, at("2026-12-22T12:00:00Z"), "UTC", own));
  });
  it("the year ends as any other day does", () => {
    expect(backAt("2027-01-01T00:00:00Z", at("2026-12-31T20:00:00Z"), "UTC", true)).toBe("tomorrow at 12:00 am");
  });
  it("another day than today or tomorrow is named by its date, so a sentence is never wrong", () => {
    expect(backAt("2026-12-26T00:00:00Z", at("2026-12-22T12:00:00Z"), "UTC", true)).toBe("on 26 December at 12:00 am");
  });
  it("a time that cannot be read says nothing", () => {
    expect(backAt("soon", at("2026-12-22T12:00:00Z"), "UTC", true)).toBe("");
  });
});
