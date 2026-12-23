import { describe, expect, it } from "vitest";
import { HIDDEN, REPORT, REPORTS, reasonCounts } from "@/lib/words";

describe("the words of a report", () => {
  it("are the ones that were agreed", () => {
    expect(REPORT).toMatchObject({
      menu: "More about this manga",
      item: "Report this manga",
      title: "Report this manga",
      note: "Say more, if you like",
      send: "Send report",
      smallPrint: "The site owner reads this. It does not say who sent it.",
      sent: "Thank you. The site owner will look at it.",
    });
    expect(REPORT.reasons).toEqual({ copyright: "It copies a book it should not", harmful: "It is harmful or hateful", other: "Something else" });
  });
  it("count one letter and many", () => {
    expect([REPORT.left(1), REPORT.left(0), REPORT.left(40)]).toEqual(["1 letter left", "0 letters left", "40 letters left"]);
  });
});

describe("the words of the site owner's list", () => {
  it("are the ones that were agreed", () => {
    expect(REPORTS).toMatchObject({ title: "Reports", empty: "No reports.", hide: "Hide this manga", show: "Show it again", nothingWrong: "Nothing wrong", newer: "A new report came in. Read it first." });
  });
  it("count each reason, the most first; a reason that this page does not know is something else", () => {
    expect(reasonCounts({ harmful: 1, copyright: 3 })).toEqual([
      { label: REPORT.reasons.copyright, count: 3 },
      { label: REPORT.reasons.harmful, count: 1 },
    ]);
    expect(reasonCounts({ other: 1, spam: 2, copyright: 0 })).toEqual([{ label: REPORT.reasons.other, count: 3 }]);
    expect(reasonCounts({})).toEqual([]);
  });
});

describe("a manga that the site owner hid", () => {
  it("says so to its maker, in the agreed words", () => {
    expect(`${HIDDEN.maker.title} ${HIDDEN.maker.line}`).toBe("The site owner hid this manga. Only you and the site owner can see it.");
  });
});
