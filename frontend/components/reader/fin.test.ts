import { describe, expect, it } from "vitest";
import type { EditionStatus } from "@/lib/api";
import { canShowFin, finLine } from "./fin";

const ALL: EditionStatus[] = [
  "queued",
  "understanding",
  "planning",
  "awaiting_plan_review",
  "drawing",
  "complete",
  "completed_with_failures",
  "failed",
  "cancelled",
];

describe("canShowFin", () => {
  it("is true for a finished manga only: complete and completed_with_failures", () => {
    for (const s of ALL) expect(canShowFin(s), s).toBe(s === "complete" || s === "completed_with_failures");
  });
  it("is false while the edition is not known", () => {
    expect(canShowFin(null)).toBe(false);
    expect(canShowFin(undefined)).toBe(false);
  });
});

describe("finLine", () => {
  it("names the book, the page count and who made it", () => {
    expect(finLine("Four Tales", 18)).toBe("Four Tales · 18 pages · made by you");
  });
  it("says page for one page", () => {
    expect(finLine("X", 1)).toBe("X · 1 page · made by you");
  });
});
