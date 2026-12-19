import { describe, expect, it } from "vitest";
import type { EditionStatus } from "@/lib/api";
import { canShowFin, finLine, finSentence } from "./fin";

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

describe("finSentence", () => {
  it("says all the pages when none is missing", () => {
    expect(finSentence(6, 0)).toBe("You read all 6 pages.");
    expect(finSentence(2, 0)).toBe("You read all 2 pages.");
  });
  it("says the one page for a one-page manga", () => {
    expect(finSentence(1, 0)).toBe("You read the one page.");
  });
  it("counts the drawn pages and says how many are missing", () => {
    expect(finSentence(6, 2)).toBe("You read the 6 drawn pages. 2 pages are missing.");
    expect(finSentence(7, 1)).toBe("You read the 7 drawn pages. 1 page is missing.");
    expect(finSentence(1, 3)).toBe("You read the 1 drawn page. 3 pages are missing.");
    expect(finSentence(1, 1)).toBe("You read the 1 drawn page. 1 page is missing.");
    expect(finSentence(2, 1)).toBe("You read the 2 drawn pages. 1 page is missing.");
  });
  it("never says the words a failed page uses", () => {
    expect(finSentence(6, 2)).not.toMatch(/could not be drawn/);
  });
});
