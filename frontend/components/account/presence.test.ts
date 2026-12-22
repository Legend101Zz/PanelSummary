import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXIT_MS, presenceAfter, type Presence } from "./presence";

describe("presenceAfter", () => {
  const cases: [Presence, boolean, Presence][] = [
    ["closed", true, "open"],
    ["open", false, "closing"],
    ["closing", true, "open"],
    ["closing", false, "closing"],
    ["closed", false, "closed"],
    ["open", true, "open"],
  ];
  for (const [prev, open, want] of cases) {
    it(`(${prev}, ${open}) is ${want}`, () => {
      expect(presenceAfter(prev, open)).toBe(want);
    });
  }

  it("never goes from closing to closed by itself: only the timer does that", () => {
    expect(presenceAfter("closing", false)).toBe("closing");
  });
});

describe("EXIT_MS", () => {
  it("is a short exit, between 140 and 180 ms, and the same as --app-exit", () => {
    expect(EXIT_MS).toBeGreaterThanOrEqual(140);
    expect(EXIT_MS).toBeLessThanOrEqual(180);
    const tokens = readFileSync(new URL("../../app/tokens.css", import.meta.url), "utf8");
    expect(tokens).toContain(`--app-exit: ${EXIT_MS}ms;`);
  });
});
