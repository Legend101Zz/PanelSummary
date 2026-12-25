import { describe, expect, it } from "vitest";
import { ApiError, type BookDetail, type EditionDetail, type EditionStatus, type PageStatus } from "@/lib/api";
import { PARTS_WAIT_MS, afterFailedLoad, bookGate, bookPageState, bookReady, partsReady, stateBadge, EDITIONS_STALL_MS, type BookPageState } from "./pageState";

type Ed = Pick<EditionDetail, "status" | "pages" | "page_total" | "provider_stop" | "lane" | "queue">;

const page = (n: number, status: PageStatus) => ({ page_number: n, section_id: "s1", status, attempts: 1, beat: "", error: null });

function ed(status: EditionStatus, over: Partial<Ed> = {}): Ed {
  return { status, pages: [], page_total: 0, provider_stop: null, ...over };
}

const parsed: Pick<BookDetail, "status"> = { status: "parsed" };
const idle = { choosing: false, firstPageJustArrived: false };

describe("bookPageState", () => {
  it("a failed book is unreadable, whatever else is true", () => {
    expect(bookPageState({ status: "failed" }, null, idle)).toBe("unreadable");
    expect(bookPageState({ status: "failed" }, ed("drawing"), { choosing: true, firstPageJustArrived: true })).toBe("unreadable");
  });

  it("no edition: before, or choose while the owner is choosing", () => {
    expect(bookPageState(parsed, null, idle)).toBe("before");
    expect(bookPageState(parsed, null, { choosing: true, firstPageJustArrived: false })).toBe("choose");
  });

  it("no edition and nothing to draw it with (no page left, or the day's budget used): out of ink, also while choosing", () => {
    expect(bookPageState(parsed, null, { ...idle, ink: true })).toBe("ink");
    expect(bookPageState(parsed, null, { ...idle, choosing: true, ink: true })).toBe("ink");
    // a book that has a manga keeps the state of the manga; the panel says why it cannot go on
    expect(bookPageState(parsed, ed("cancelled"), { ...idle, ink: true })).toBe("stopped");
    expect(bookPageState({ status: "failed" }, null, { ...idle, ink: true })).toBe("unreadable");
  });

  it.each(["queued", "understanding", "planning", "drawing"] as const)("a free manga that waits in line is queued, whatever its status (%s: a run cut when making closed)", (s) => {
    const queue = { ahead: 0, closed: s !== "queued" };
    expect(bookPageState(parsed, ed(s, { lane: "free", queue }), idle)).toBe("queued");
    expect(bookPageState(parsed, ed(s, { lane: "free", queue }), { ...idle, firstPageJustArrived: true })).toBe("queued");
    // a run whose runner has died waits for the next one: it is in line, not at work
    expect(bookPageState(parsed, ed(s, { lane: "free", queue: { ahead: 2, closed: false } }), idle)).toBe("queued");
    expect(bookPageState(parsed, ed(s, { lane: "free", queue: null }), idle)).toBe("drawing");
    // the site owner's own manga waits as it did
    expect(bookPageState(parsed, ed(s, { lane: "owner", queue }), idle)).toBe("drawing");
  });
  it("a free manga that ended is not in line, whatever is left in the field", () => {
    expect(bookPageState(parsed, ed("cancelled", { lane: "free", queue: { ahead: 0, closed: true } }), idle)).toBe("stopped");
  });

  it("a plan that waits for approval is review", () => {
    expect(bookPageState(parsed, ed("awaiting_plan_review"), idle)).toBe("review");
    expect(bookPageState(parsed, ed("awaiting_plan_review"), { choosing: true, firstPageJustArrived: true })).toBe("review");
  });

  it.each(["queued", "understanding", "planning", "drawing"] as const)("active status %s is drawing", (s) => {
    expect(bookPageState(parsed, ed(s), idle)).toBe("drawing");
  });

  it.each(["queued", "understanding", "planning", "drawing"] as const)("active status %s with page 1 just arrived is ready1", (s) => {
    expect(bookPageState(parsed, ed(s), { choosing: false, firstPageJustArrived: true })).toBe("ready1");
  });

  it("firstPageJustArrived does nothing once the run is no longer active", () => {
    expect(bookPageState(parsed, ed("complete"), { choosing: false, firstPageJustArrived: true })).toBe("finished");
  });

  it("complete is finished", () => {
    expect(bookPageState(parsed, ed("complete", { pages: [page(1, "accepted")], page_total: 1 }), idle)).toBe("finished");
  });

  it("completed_with_failures is partial", () => {
    expect(bookPageState(parsed, ed("completed_with_failures", { pages: [page(1, "accepted"), page(2, "failed")], page_total: 2 }), idle)).toBe("partial");
  });

  it("cancelled is stopped", () => {
    expect(bookPageState(parsed, ed("cancelled"), idle)).toBe("stopped");
  });

  it("failed with a provider stop is stopped, even with no page drawn", () => {
    expect(bookPageState(parsed, ed("failed", { provider_stop: { code: "PROVIDER_LIMIT", stage: "drawing" } }), idle)).toBe("stopped");
  });

  it("failed with an accepted page is stopped", () => {
    expect(bookPageState(parsed, ed("failed", { pages: [page(1, "accepted"), page(2, "failed")], page_total: 2 }), idle)).toBe("stopped");
  });

  it("failed with no provider stop and no accepted page is run-failed", () => {
    expect(bookPageState(parsed, ed("failed"), idle)).toBe("run-failed");
    expect(bookPageState(parsed, ed("failed", { pages: [page(1, "failed"), page(2, "pending")], page_total: 2 }), idle)).toBe("run-failed");
  });

  it("every edition status maps to a state", () => {
    const all: EditionStatus[] = ["queued", "understanding", "planning", "awaiting_plan_review", "drawing", "complete", "completed_with_failures", "failed", "cancelled"];
    for (const s of all) expect(bookPageState(parsed, ed(s), idle)).toBeTruthy();
  });

  it("an unknown future status falls back to drawing", () => {
    expect(bookPageState(parsed, ed("paused" as EditionStatus), idle)).toBe("drawing");
  });
});

describe("stateBadge", () => {
  const cases: [BookPageState, string, string][] = [
    ["ink", "Not drawn yet", "plain"],
    ["queued", "In line", "plain"],
    ["before", "Not drawn yet", "plain"],
    ["choose", "Not drawn yet", "plain"],
    ["review", "Not drawn yet", "plain"],
    ["drawing", "Drawing now", "sky"],
    ["ready1", "Drawing now", "sky"],
    ["stopped", "Stopped", "sun"],
    ["partial", "Finished, some missing", "ink"],
    ["finished", "Finished", "ink"],
    ["unreadable", "Couldn\u2019t read PDF", "warn"],
    ["run-failed", "Run failed", "warn"],
  ];
  it.each(cases)("%s -> %s (%s)", (state, text, tone) => {
    expect(stateBadge(state)).toEqual({ text, tone });
  });

  it("partial says how many pages are missing when it is told", () => {
    expect(stateBadge("partial", { missing: 2 })).toEqual({ text: "Finished, 2 missing", tone: "ink" });
  });

  it("only stopped is sun, and no badge says PAGE 1 IS READY! (that is a starburst)", () => {
    const states: BookPageState[] = cases.map((c) => c[0]);
    expect(states.filter((s) => stateBadge(s).tone === "sun")).toEqual(["stopped"]);
    expect(states.filter((s) => /PAGE 1/i.test(stateBadge(s).text))).toEqual([]);
  });

  it("partial without a count says some are missing", () => {
    expect(stateBadge("partial")).toEqual({ text: "Finished, some missing", tone: "ink" });
    expect(stateBadge("partial", {})).toEqual({ text: "Finished, some missing", tone: "ink" });
  });

  it("partial with none missing (every page drawn, key points left out) says Finished", () => {
    // completed_with_failures with every page accepted: the run note says "Every page is drawn."
    expect(stateBadge("partial", { missing: 0 })).toEqual({ text: "Finished", tone: "ink" });
  });

  it("uses the typographic apostrophe", () => {
    expect(stateBadge("unreadable").text).toContain("\u2019");
  });
});

const BOOK = { status: "parsed" } as unknown as BookDetail;

describe("bookReady: the page draws its top only once the book and its editions have both answered", () => {
  it("is false until there is a book", () => {
    expect(bookReady(null, true)).toBe(false);
    expect(bookReady(null, false)).toBe(false);
  });
  it("is false until the editions have answered, even with the book there", () => {
    expect(bookReady(BOOK, false)).toBe(false);
  });
  it("is true with both", () => {
    expect(bookReady(BOOK, true)).toBe(true);
  });
});

describe("bookGate: what the page shows while it waits, and when a wait that does not end becomes a message", () => {
  it("shows the skeleton while it waits, the page when both are here", () => {
    expect(bookGate(null, false, false)).toBe("waiting");
    expect(bookGate(BOOK, false, false)).toBe("waiting");
    expect(bookGate(BOOK, true, false)).toBe("ready");
  });
  it("a book whose editions never answer ends in a message with Try again, not in a skeleton for ever", () => {
    expect(bookGate(BOOK, false, true)).toBe("stalled");
    expect(EDITIONS_STALL_MS).toBeGreaterThanOrEqual(8000);
    expect(EDITIONS_STALL_MS).toBeLessThanOrEqual(30000);
  });
  it("a failed editions request is the same as a silent one: the message with Try again, for everyone, never the book with no edition (a paid button)", () => {
    expect(bookGate(BOOK, false, false, true)).toBe("stalled");
    expect(bookGate(BOOK, false, true, true)).toBe("stalled");
  });
  it("a book that truly has no edition (an empty answer) is ready, and a failure never hides a page that is ready", () => {
    expect(bookGate(BOOK, true, false, false)).toBe("ready");
    expect(bookGate(BOOK, true, false, true)).toBe("ready");
    expect(bookGate(null, false, false, true)).toBe("waiting");
  });
  it("a stall never hides a page that is ready, and never shows for a book that has not come (that has its own error)", () => {
    expect(bookGate(BOOK, true, true)).toBe("ready");
    expect(bookGate(null, false, true)).toBe("waiting");
  });
});

describe("partsReady: the parts of the book arrive with the page, but a request that fails or is silent never holds it", () => {
  it("a book with no edition has no parts to wait for", () => {
    expect(partsReady({ hasEdition: false, answered: false, waitedOut: false })).toBe(true);
  });
  it("a book with an edition waits for its parts", () => {
    expect(partsReady({ hasEdition: true, answered: false, waitedOut: false })).toBe(false);
    expect(partsReady({ hasEdition: true, answered: true, waitedOut: false })).toBe(true);
  });
  it("a failed request counts as answered (the caller sets answered), and a silent one stops holding the page after PARTS_WAIT_MS", () => {
    expect(partsReady({ hasEdition: true, answered: false, waitedOut: true })).toBe(true);
    expect(PARTS_WAIT_MS).toBeGreaterThanOrEqual(2000);
    expect(PARTS_WAIT_MS).toBeLessThan(EDITIONS_STALL_MS);
  });
});

describe("afterFailedLoad: what a failed read of the book means for the page", () => {
  const GONE = { kind: "notfound", offline: false } as const;
  it("a 404 is a book that is not there, also after it was loaded before (removed in another tab)", () => {
    for (const before of [null, { kind: "error", offline: true } as const, GONE]) expect(afterFailedLoad(before, new ApiError("Book not found", 404))).toEqual(GONE);
  });
  it("anything else is a load that failed, and says whether the server was reached", () => {
    expect(afterFailedLoad(null, new ApiError("Can't reach PanelSummary.", 0))).toEqual({ kind: "error", offline: true });
    for (const e of [new ApiError("The server answered 500", 500), new ApiError("no", 403), new SyntaxError("<")]) expect(afterFailedLoad(null, e)).toEqual({ kind: "error", offline: false });
  });
  it("a book that is gone does not come back because a later read failed", () => {
    for (const e of [new ApiError("Can't reach PanelSummary.", 0), new ApiError("The server answered 500", 500)]) expect(afterFailedLoad(GONE, e)).toEqual(GONE);
  });
});
