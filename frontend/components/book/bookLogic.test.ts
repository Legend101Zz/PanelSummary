import { describe, expect, it } from "vitest";
import {
  actionErrorText,
  checkRange,
  drawsLine,
  estimateFor,
  failedStage,
  firstPageSeconds,
  generateOffReason,
  groupBySection,
  limitState,
  mangaRanges,
  seriesRanges,
  pageCounts,
  queuedDrawKind,
  runningSeconds,
  scopeOf,
  tookSeconds,
  toggleSection,
  usageOf,
  continueBody,
  continueRefusalText,
  continueSelection,
  resultEstimate,
  showParts,
  afterStop,
  stopAnswer,
  stopErrorAfter,
  stopErrorFor,
  stopErrorText,
  stopRun,
  stopSettled,
  stopStillAsked,
  WHOLE_BOOK,
  type StopError,
} from "./bookLogic";
import { afterLook, beforeFor, holdsPaidButtons, type PaidKind, type StartCheck } from "./startCheck";
import { ApiError, type EditionDetail } from "@/lib/api";
import { NEWER_PART_SHOWN, STOP_UNSURE } from "@/lib/words";

const pg = (n: number, status: string, section = "s1") => ({ page_number: n, section_id: section, status: status as never, attempts: 1, beat: `beat ${n}`, error: null });
const book = {
  sections: [
    { id: "s1", title: "The Happy Prince", page_start: 3, page_end: 16, word_count: 3471 },
    { id: "s2", title: "The Nightingale", page_start: 17, page_end: 26, word_count: 2323 },
    { id: "s3", title: "The Selfish Giant", page_start: 25, page_end: 30, word_count: 1000 },
  ],
  page_words: Array.from({ length: 30 }, () => 100),
  page_count: 30,
  word_count: 6794,
};

describe("times", () => {
  it("adds the earlier jobs to the current job", () => {
    const e = { created_at: "2026-10-10T10:00:00Z", active_seconds: 60, job: { created_at: "2026-10-10T10:00:00Z" } } as never;
    expect(runningSeconds(e, Date.parse("2026-10-10T10:01:00Z"))).toBe(120);
  });
  it("uses active_seconds for 'Took', and finished_at - created_at for a v0.1 run", () => {
    expect(tookSeconds({ created_at: "x", finished_at: null, active_seconds: 428, job: null })).toBe(428);
    expect(tookSeconds({ created_at: "2026-10-10T10:00:00Z", finished_at: "2026-10-10T10:07:08Z", active_seconds: null, job: null })).toBe(428);
  });
  it("uses page_1_at, and falls back to first_page_at", () => {
    const base = { created_at: "2026-10-10T10:00:00Z" };
    expect(firstPageSeconds({ ...base, timings: { page_1_at: "2026-10-10T10:03:58Z", first_page_at: "2026-10-10T10:03:47Z" } })).toEqual({ seconds: 238, exact: true });
    expect(firstPageSeconds({ ...base, timings: { first_page_at: "2026-10-10T10:03:47Z" } })).toEqual({ seconds: 227, exact: false });
    expect(firstPageSeconds({ ...base, timings: {} })).toBeNull();
  });
});

describe("pages", () => {
  const pages = [pg(1, "accepted"), pg(2, "accepted"), pg(3, "drawing"), pg(4, "pending"), pg(5, "pending"), pg(6, "failed")];
  it("counts pages, with waiting pages that have no row yet", () => {
    expect(pageCounts(pages, 8)).toEqual({ drawn: 2, failed: 1, drawing: 1, waiting: 4, total: 8 });
  });
  it("groups pages by section and finds manga ranges", () => {
    const p = [pg(1, "accepted", "s1"), pg(2, "accepted", "s1"), pg(3, "accepted", "s2")];
    expect(groupBySection(p).map((g) => g.pages.length)).toEqual([2, 1]);
    expect(mangaRanges(p).get("s1")).toEqual([1, 2]);
  });
});

describe("the stage of a failed run", () => {
  const base = { error: null, has_plan: false, page_total: 0, provider_stop: null, pages: [] };
  it("reads the stage from a provider stop, the error text, or what exists", () => {
    expect(failedStage({ ...base, provider_stop: { code: "PROVIDER_LIMIT", stage: "plan" } })).toBe("planning");
    expect(failedStage({ ...base, error: "understanding failed after 2 attempts" })).toBe("reading");
    expect(failedStage({ ...base, error: "plan failed after 2 attempts" })).toBe("planning");
    // the job runner records a crash with the exception name first
    expect(failedStage({ ...base, error: "RuntimeError: plan failed after 2 attempts: odd text" })).toBe("planning");
    expect(failedStage({ ...base, error: "RuntimeError: understanding failed after 2 attempts: x" })).toBe("reading");
    expect(failedStage({ ...base, has_plan: true, page_total: 8, error: "boom" })).toBe("drawing");
    expect(failedStage(base)).toBe("reading");
  });
});

describe("choose sections", () => {
  it("makes the scope of a choice", () => {
    expect(scopeOf(WHOLE_BOOK, 30)).toBeNull();
    expect(scopeOf({ mode: "sections", sectionIds: [], from: "", to: "" }, 30)).toBeUndefined();
    expect(scopeOf({ mode: "sections", sectionIds: ["s1"], from: "", to: "" }, 30)).toEqual({ section_ids: ["s1"] });
    expect(scopeOf({ mode: "range", sectionIds: [], from: "3", to: "40" }, 30)).toBeUndefined();
    expect(scopeOf({ mode: "range", sectionIds: [], from: "3", to: "20" }, 30)).toEqual({ pdf_page_from: 3, pdf_page_to: 20 });
  });
  it("checks a page range in words", () => {
    expect(checkRange("", "5", 30).hint).toMatch(/first and the last/);
    expect(checkRange("0", "5", 30).hint).toMatch(/pages 1 to 30/);
    expect(checkRange("9", "5", 30).hint).toMatch(/comes after/);
    expect(checkRange("3", "5", 30).ok).toBe(true);
  });
  it("counts words and PDF pages of a choice (a page shared by two sections counts once)", () => {
    expect(usageOf(book, null)).toEqual({ words: 6794, pages: 30, estimated: false });
    expect(usageOf(book, { section_ids: ["s2", "s3"] })).toEqual({ words: 3323, pages: 14, estimated: false });
    expect(usageOf(book, { pdf_page_from: 3, pdf_page_to: 12 })).toEqual({ words: 1000, pages: 10, estimated: true });
  });
  it("says how far over the limit a choice is", () => {
    const limits = { max_pdf_pages: 75, max_source_words: 17500 };
    expect(limitState({ words: 20000, pages: 80, estimated: false }, limits)).toEqual({ inside: false, overWords: 2500, overPages: 5 });
    expect(limitState({ words: 100, pages: 5, estimated: false }, limits).inside).toBe(true);
  });
  it("keeps sections in book order and words the line under the estimate", () => {
    expect(toggleSection(["s2"], "s1", book.sections)).toEqual(["s1", "s2"]);
    expect(toggleSection(["s1", "s2"], "s1", book.sections)).toEqual(["s2"]);
    expect(drawsLine(book, { section_ids: ["s1"] })).toBe("Draws 1 of 3 sections: The Happy Prince.");
    expect(drawsLine(book, { pdf_page_from: 3, pdf_page_to: 40 })).toBe("Draws PDF pages 3–40.");
  });
  it("never puts the hook words in the reason of an off Generate", () => {
    const r = generateOffReason({ bookStatus: "parsed", blocked: true, choiceIncomplete: false, overLimit: false });
    expect(r).not.toContain("Generate manga");
    expect(generateOffReason({ bookStatus: "parsed", blocked: false, choiceIncomplete: false, overLimit: false })).toBeNull();
    expect(generateOffReason({ bookStatus: "failed", blocked: false, choiceIncomplete: false, overLimit: false })).toBe("Off because the PDF could not be read.");
    expect(generateOffReason({ bookStatus: "uploaded", blocked: false, choiceIncomplete: false, overLimit: false })).toBe("Available when the PDF is read.");
  });
});

describe("action errors", () => {
  it("says what failed, the reason, and the next step", () => {
    expect(actionErrorText("cancel", "The server answered 500", 500)).toBe("Drawing could not be stopped. The server answered 500. Try again in a moment.");
    expect(actionErrorText("resume", "", 0)).toBe("Drawing could not be resumed. Check that the server is running, then try again.");
    expect(actionErrorText("generate", "This selection has 20,000 words.", 422)).toMatch(/^Generate did not start\. This selection has 20,000 words\. Nothing was started and nothing was spent\./);
    expect(actionErrorText("generate", "Can't reach the PanelSummary server.", 0)).toBe("Generate did not start. Check that the server is running, then try again.");
    expect(actionErrorText("generate", "A run is not finished.", 409)).toContain("Nothing was started and nothing was spent.");
    expect(actionErrorText("redraw", "Nope", 409, 4)).toBe("Page 4 could not be drawn again. Nope. Try again in a moment.");
    // trying again does not help a person who signed out, or who may not do this
    expect(actionErrorText("resume", "Sign in first.", 401)).toBe("Drawing could not be resumed. Sign in first.");
    expect(actionErrorText("cancel", "This manga belongs to someone else.", 403)).toBe("Drawing could not be stopped. This manga belongs to someone else.");
  });
});

describe("a queued run on an edition with a plan", () => {
  const q = (pages: ReturnType<typeof pg>[], timings?: { drawing_started_at?: string }, over: object = {}) => ({ status: "queued" as const, has_plan: true, pages, timings, ...over });
  it("is the first draw right after a plan review is approved (no page, drawing never began)", () => {
    expect(queuedDrawKind(q([]))).toBe("first");
    expect(queuedDrawKind(q([pg(1, "pending")]))).toBe("first");
  });
  it("is drawing again after a retry (failed page) or after a stop (accepted page, or drawing began)", () => {
    expect(queuedDrawKind(q([pg(1, "accepted"), pg(2, "failed")]))).toBe("again");
    expect(queuedDrawKind(q([pg(1, "accepted")]))).toBe("again");
    expect(queuedDrawKind(q([], { drawing_started_at: "2026-10-10T10:00:00Z" }))).toBe("again");
  });
  it("is neither without a plan or when not queued", () => {
    expect(queuedDrawKind(q([], undefined, { has_plan: false }))).toBeNull();
    expect(queuedDrawKind(q([], undefined, { status: "drawing" }))).toBeNull();
  });
});

describe("continue with the next section", () => {
  const remaining = [
    { id: "s2", title: "Two", page_start: 3, page_end: 4, word_count: 300 },
    { id: "s3", title: "Three", page_start: 5, page_end: 6, word_count: 300 },
    { id: "s4", title: "Four", page_start: 7, page_end: 8, word_count: 300 },
  ];
  it("starts with the next section and keeps a chosen set in book order", () => {
    expect(continueSelection(null, remaining)).toEqual(["s2"]);
    expect(continueSelection(["s4", "s3"], remaining)).toEqual(["s3", "s4"]);
    expect(continueSelection(["s1"], remaining)).toEqual([]);
    expect(continueSelection(null, [])).toEqual([]);
  });
  it("builds the body with continue_from, the sections and the review preference only when it is set", () => {
    expect(continueBody("e1", ["s2"])).toEqual({ continue_from: "e1", section_ids: ["s2"] });
    expect(continueBody("e1", ["s2"], false)).toEqual({ continue_from: "e1", section_ids: ["s2"], review_plan: false });
    expect(continueBody("e1", ["s2"], null)).toEqual({ continue_from: "e1", section_ids: ["s2"] });
  });
  it("shows the parts list from two parts", () => {
    expect(showParts(undefined)).toBe(false);
    expect(showParts([1])).toBe(false);
    expect(showParts([1, 2])).toBe(true);
  });
});

describe("Contents ranges of a continued book", () => {
  const part = (n: number, edition_id: string, section_ids: string[], first: number, last: number | null) => ({
    part: n, edition_id, status: "complete" as const, scope: null, section_ids, section_titles: [], first_page_number: first,
    last_page_number: last, page_total: 0, pages_accepted: 0, pages_failed: 0,
  });
  const two = { book_id: "b", parts: [part(1, "e1", ["s1"], 1, 9), part(2, "e2", ["s2", "s3"], 10, 19)], remaining: [], can_continue: false, continue_from: null };
  const e2 = { id: "e2", pages: [pg(1, "accepted", "s2"), pg(2, "accepted", "s2"), pg(3, "accepted", "s3"), pg(4, "accepted", "s3"), pg(5, "accepted", "s3"), pg(6, "accepted", "s3"), pg(7, "accepted", "s3"), pg(8, "accepted", "s3"), pg(9, "accepted", "s3"), pg(10, "accepted", "s3")] };
  it("shows part 1's range under its section, in the series numbers", () => {
    const r = seriesRanges(two, e2);
    expect(r.get("s1")).toEqual([1, 9]);
  });
  it("moves the shown part's sections to the series numbers", () => {
    const r = seriesRanges(two, e2);
    expect(r.get("s2")).toEqual([10, 11]);
    expect(r.get("s3")).toEqual([12, 19]);
  });
  it("uses the part range when the shown edition is not that part", () => {
    expect(seriesRanges(two, { id: "e1", pages: [] }).get("s2")).toEqual([10, 19]);
  });
  it("skips a part whose plan does not exist yet", () => {
    const p = { ...two, parts: [two.parts[0], part(2, "e2", ["s2"], 10, null)] };
    expect(seriesRanges(p, { id: "e2", pages: [] }).has("s2")).toBe(false);
  });
  it("changes nothing for one edition or no parts data", () => {
    const one = { ...two, parts: [two.parts[0]] };
    const e1 = { id: "e1", pages: [pg(1, "accepted", "s1"), pg(2, "accepted", "s1")] };
    expect(seriesRanges(one, e1).get("s1")).toEqual([1, 2]);
    expect(seriesRanges(null, e1).get("s1")).toEqual([1, 2]);
  });
});

describe("the estimate of the chosen scope belongs to that scope", () => {
  const whole = { id: "whole" } as never;
  const a = { id: "a" } as never;
  const A = JSON.stringify({ section_ids: ["s1"] });
  const B = JSON.stringify({ section_ids: ["s1", "s2"] });
  it("the whole book shows the whole book's estimate, a choice not made shows none", () => {
    expect(estimateFor(null, "null", whole, { key: A, estimate: a })).toBe(whole);
    expect(estimateFor(undefined, "null", whole, { key: A, estimate: a })).toBeUndefined();
  });
  it("a choice shows the estimate asked for that choice", () => {
    expect(estimateFor({ section_ids: ["s1"] }, A, whole, { key: A, estimate: a })).toBe(a);
  });
  it("when the choice changes the old estimate is gone in the same render (undefined: loading), and a late answer for the old choice never shows", () => {
    expect(estimateFor({ section_ids: ["s1", "s2"] }, B, whole, { key: A, estimate: a })).toBeUndefined();
    expect(estimateFor({ section_ids: ["s1", "s2"] }, B, whole, null)).toBeUndefined();
  });
  it("a failed estimate of this choice is null (no estimate), not loading", () => {
    expect(estimateFor({ section_ids: ["s1"] }, A, whole, { key: A, estimate: null })).toBeNull();
  });
});

describe("resultEstimate: a result is compared with the estimate of its own edition, or with none", () => {
  const part1 = { pages: 1 } as never;
  const part2 = { pages: 2 } as never;
  it("part 1's estimate is part 1's only: after Continue, part 2 has none until its own answers", () => {
    expect(resultEstimate(null, "e1")).toBeUndefined();
    expect(resultEstimate({ editionId: "e1", estimate: part1 }, "e1")).toBe(part1);
    expect(resultEstimate({ editionId: "e1", estimate: part1 }, "e2")).toBeUndefined();
    expect(resultEstimate({ editionId: "e2", estimate: part2 }, "e2")).toBe(part2);
  });
  it("an estimate that failed is none (null), and is not waited for any longer, for its own edition only", () => {
    expect(resultEstimate({ editionId: "e1", estimate: null }, "e1")).toBeNull();
    expect(resultEstimate({ editionId: "e1", estimate: null }, "e2")).toBeUndefined();
  });
  it("no edition on the page: nothing to compare", () => {
    expect(resultEstimate({ editionId: "e1", estimate: part1 }, undefined)).toBeUndefined();
  });
});

describe("what a refused Continue says", () => {
  const NEWER = "This book already has a newer part. Reload the page to see it.";
  it("the page is behind: when it shows the newer part now it says so, otherwise it says the server's sentence and nothing else", () => {
    expect(NEWER_PART_SHOWN).toBe("This book already has a newer part. It is shown now.");
    expect(continueRefusalText(409, NEWER, true)).toBe(NEWER_PART_SHOWN);
    expect(continueRefusalText(409, NEWER, false)).toBe(NEWER);
  });
  it("a scope the server refuses keeps its words: the reason, that nothing was spent, and what to do", () => {
    expect(continueRefusalText(422, "This scope repeats text", false)).toBe("This scope repeats text. Nothing was started and nothing was spent. Choose other sections and try again.");
    expect(continueRefusalText(422, "", false)).toBe("Nothing was started and nothing was spent. Choose other sections and try again.");
  });
});

describe("Stop: a failed Stop always shows, and a Stop that went through never says it failed", () => {
  it("the stop fails: the error is returned, and the edition is not reloaded", async () => {
    const calls: string[] = [];
    const err = new Error("Bad gateway");
    const r = await stopRun({ cancel: async () => { calls.push("cancel"); throw err; }, reload: async () => { calls.push("reload"); }, accepted: () => calls.push("accepted") });
    expect(r).toEqual({ kind: "failed", error: err });
    expect(calls).toEqual(["cancel"]);
  });
  it("the stop went through and the reload fails: it says nothing false, and the page has the server's answer to show", async () => {
    const calls: string[] = [];
    const r = await stopRun({ cancel: async () => { calls.push("cancel"); return { id: "e1", status: "cancelled" }; }, reload: async () => { calls.push("reload"); throw new Error("down"); }, accepted: (answer) => calls.push(`accepted ${(answer as { status: string }).status}`) });
    expect(r).toEqual({ kind: "stopped" });
    expect(calls).toEqual(["cancel", "accepted cancelled", "reload"]);
  });
  it("the stop went through and the reload answers: stopped", async () => {
    expect(await stopRun({ cancel: async () => {}, reload: async () => {}, accepted: () => {} })).toEqual({ kind: "stopped" });
  });
  const err = { editionId: "e1", text: "Drawing could not be stopped. Try again in a moment." };
  const ed = (id: string, status: string) => ({ id, status }) as never;
  it("a failed Stop shows while its edition is running, queued or waits for a plan review", () => {
    for (const status of ["queued", "understanding", "planning", "awaiting_plan_review", "drawing"]) expect(stopErrorFor(err, ed("e1", status))).toBe(err.text);
  });
  it("and goes when the run has ended, when another edition is shown, or when there is none", () => {
    for (const status of ["complete", "completed_with_failures", "failed", "cancelled"]) expect(stopErrorFor(err, ed("e1", status))).toBeNull();
    expect(stopErrorFor(err, ed("e2", "drawing"))).toBeNull();
    expect(stopErrorFor(err, null)).toBeNull();
    expect(stopErrorFor(null, ed("e1", "drawing"))).toBeNull();
  });
});

describe("a failed Stop's error ends with the run it was about", () => {
  const KINDS: PaidKind[] = ["generate", "continue", "resume", "retry", "approve", "redraw"];
  const failed: StopError = { editionId: "e1", text: "Drawing could not be stopped. Try again in a moment." };
  const ed = (id: string, status: EditionDetail["status"], job_id = "j1", cancel_requested = false) => ({ id, status, job_id, job: { cancel_requested } }) as unknown as EditionDetail;
  // the edition each button is pressed on after the Stop failed, and the run the press makes
  const pressedOn: Record<PaidKind, EditionDetail["status"]> = { generate: "cancelled", continue: "complete", resume: "cancelled", retry: "completed_with_failures", approve: "awaiting_plan_review", redraw: "complete" };

  it.each(KINDS)("%s: the press ends it, so the next run never shows it, in the same edition or a new one", (kind) => {
    const after = stopErrorAfter(failed, { press: kind });
    expect(after).toBeNull();
    for (const status of ["queued", "planning", "drawing"] as const) {
      expect(stopErrorFor(after, ed("e1", status, "j2"))).toBeNull();
      expect(stopErrorFor(after, ed("e2", status, "j2"))).toBeNull();
    }
  });
  it.each(KINDS.filter((k) => k !== "approve"))("%s: the run ended before the press, and that alone ends it for good", (kind) => {
    const after = stopErrorAfter(failed, { edition: ed("e1", pressedOn[kind]) });
    expect(after).toBeNull();
    expect(stopErrorFor(after, ed("e1", "drawing", "j2"))).toBeNull();
  });
  it("a run that goes on keeps it, poll after poll, and so does a plan that waits; no edition on the page proves nothing", () => {
    for (const status of ["queued", "understanding", "planning", "drawing", "awaiting_plan_review"] as const) expect(stopErrorAfter(failed, { edition: ed("e1", status) })).toBe(failed);
    expect(stopErrorAfter(failed, { edition: null })).toBe(failed);
    expect(stopErrorAfter(null, { edition: ed("e1", "drawing") })).toBeNull();
  });
  it("another edition on the page ends it: coming back cannot bring it back", () => {
    expect(stopErrorAfter(failed, { edition: ed("e2", "drawing") })).toBeNull();
  });
  it("Stop fails in the plan review while a check from Approve holds the page: no paid press can go out, so it stays, also on the run the look finds (a new job)", () => {
    const check: StartCheck = { id: 1, kind: "approve", phase: "looking", before: beforeFor("approve", ed("e1", "awaiting_plan_review")), looks: 0 };
    expect(holdsPaidButtons(check)).toBe(true);
    expect(stopErrorFor(failed, ed("e1", "awaiting_plan_review"))).toBe(failed.text);
    expect(afterLook(check, { kind: "found-loaded", editionId: "e1" })).toBeNull();
    const found = ed("e1", "drawing", "j2");
    expect(stopErrorFor(stopErrorAfter(failed, { edition: found }), found)).toBe(failed.text);
  });
  it("the server shows that the run was asked to stop: the Stop did arrive, so the error goes and stays gone", () => {
    const stopping = ed("e1", "drawing", "j1", true);
    expect(stopSettled(stopping)).toBe(true);
    expect(stopErrorFor(failed, stopping)).toBeNull();
    expect(stopErrorAfter(failed, { edition: stopping })).toBeNull();
  });
  it("a Stop asked of the job that made the plan is not a stop of the plan review", () => {
    expect(stopSettled(ed("e1", "awaiting_plan_review", "j1", true))).toBe(false);
    expect(stopErrorFor(failed, ed("e1", "awaiting_plan_review", "j1", true))).toBe(failed.text);
  });
});

describe("the page's own 'Stopping' gives way to what a later read says", () => {
  const read = (status: EditionDetail["status"], job: object | null) => ({ status, job }) as unknown as EditionDetail;
  it("Stop met Approve half way: the answer said queued, nothing was asked to stop, and the drawing goes on: not stopping", () => {
    expect(stopStillAsked(read("queued", { id: "j1", cancel_requested: false }))).toBe(false);
    expect(stopStillAsked(read("drawing", { id: "j2", cancel_requested: false }))).toBe(false);
  });
  it("the stopped run ended while this tab was hidden and another tab resumed it: the new run is not stopping", () => {
    expect(stopStillAsked(read("drawing", { id: "j2", cancel_requested: false }))).toBe(false);
  });
  it("the run that was asked to stop is stopping until it ends", () => {
    expect(stopStillAsked(read("drawing", { id: "j1", cancel_requested: true }))).toBe(true);
  });
  it("a read without the job proves nothing: the page keeps saying what the server's answer to Stop said", () => {
    expect(stopStillAsked(read("drawing", null))).toBe(true);
  });
});

describe("the words of a failed Stop say only what the answer proves", () => {
  it("the server said no: it could not be stopped, with the reason", () => {
    expect(stopErrorText(new ApiError("It was started at the same moment. Press Stop again if you still want to stop it.", 409))).toBe("Drawing could not be stopped. It was started at the same moment. Press Stop again if you still want to stop it. Try again in a moment.");
  });
  it.each([0, 408, 500, 502, 504])("no clear answer (%i): it may have been stopped, so it does not say that it could not be", (status) => {
    expect(stopErrorText(new ApiError("Bad gateway", status))).toBe(STOP_UNSURE);
  });
  it("a broken body is no clear answer either, and the words claim neither", () => {
    expect(stopErrorText(new SyntaxError("Unexpected end of JSON input"))).toBe(STOP_UNSURE);
    expect(STOP_UNSURE).not.toMatch(/could not be stopped|has stopped|was stopped/i);
  });
});

describe("an accepted Stop shows from the server's own answer, before and without the reload", () => {
  const held = (status: EditionDetail["status"], over: object = {}) => ({ id: "e1", status, job_id: "j1", job: { id: "j1", cancel_requested: false }, pages: [pg(1, "pending"), pg(2, "pending")], has_plan: true, ...over }) as unknown as EditionDetail;
  const answer = (over: object = {}) => ({ id: "e1", status: "cancelled", job_id: "j1", pages_accepted: 0, ...over });

  it("the plan review: the page's edition is stopped, with its pages and the rest as they were", () => {
    const review = held("awaiting_plan_review");
    expect(afterStop(review, stopAnswer(answer(), "e1"))).toEqual({ ...review, status: "cancelled" });
  });
  it("the plan review, but the drawing had started: the page follows that run (its poll starts), not the plan's job", () => {
    const next = afterStop(held("awaiting_plan_review"), stopAnswer(answer({ status: "drawing", job_id: "j2" }), "e1"));
    expect(next).toMatchObject({ id: "e1", status: "drawing", job_id: "j2", job: null });
    expect(next?.pages).toHaveLength(2);
  });
  it("a run that is active stays as it is: its poll is on and brings the end together with the pages drawn until then", () => {
    for (const status of ["queued", "understanding", "planning", "drawing"] as const) {
      const e = held(status);
      expect(afterStop(e, stopAnswer(answer(), "e1"))).toBe(e);
    }
  });
  it("another edition, none, or a run that has ended: nothing changes", () => {
    const other = held("awaiting_plan_review", { id: "e2" });
    expect(afterStop(other, stopAnswer(answer(), "e1"))).toBe(other);
    expect(afterStop(null, stopAnswer(answer(), "e1"))).toBeNull();
    const ended = held("complete");
    expect(afterStop(ended, stopAnswer(answer(), "e1"))).toBe(ended);
  });
  it("an answer with no usable status is not used: the page stays as it is", () => {
    for (const a of [null, undefined, "ok", {}, { id: "e1" }, answer({ status: "??" }), answer({ status: "awaiting_plan_review" }), answer({ status: "complete" }), answer({ id: "e9" })]) {
      expect(stopAnswer(a, "e1")).toBeNull();
      const e = held("awaiting_plan_review");
      expect(afterStop(e, stopAnswer(a, "e1"))).toBe(e);
    }
  });
  it("an answer without the job keeps the one the page holds", () => {
    expect(stopAnswer({ id: "e1", status: "cancelled" }, "e1")).toEqual({ id: "e1", status: "cancelled", job_id: null });
    expect(afterStop(held("awaiting_plan_review"), stopAnswer({ id: "e1", status: "cancelled" }, "e1"))?.job_id).toBe("j1");
  });
});
