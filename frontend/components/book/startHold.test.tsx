import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, BookParts, EditionDetail } from "@/lib/api";
import { START_BAR_NONE, START_BAR_UNSURE, START_LOADING, START_NONE, START_UNSURE } from "@/lib/words";
import { PaidButton } from "@/components/ui";
import { ContinueNext } from "./Parts";
import { EstimateCard } from "./EstimateCard";
import { PhoneBarContent, type PhoneBarContentProps } from "./PhoneBarContent";
import { PlanReview, PlanReviewBarButton } from "./PlanReview";
import { BeatRow, PagesGrid } from "./PagesGrid";
import { RunPanel } from "./RunPanel";
import { StatusRegions } from "./StatusRegions";

// While the page finds out whether a drawing started, no paid button can be pressed and the words of the check show in the place
// where an action's words already show. None of the words says "did not start" (only a refusal does, with its own title).

const NOTE = { tone: "wait", text: START_UNSURE } as const;
const BOOK = { id: "b1", title: "T", author: "A", status: "parsed", sections: [], page_count: 8, word_count: 900, can_edit: true } as unknown as BookDetail;
const PARTS = {
  parts: [],
  remaining: [{ id: "s2", title: "Two", page_start: 3, page_end: 4, word_count: 300 }],
  can_continue: true,
  continue_from: "e1",
} as unknown as BookParts;
const ed = (status: string, pages = ["accepted", "failed"]) =>
  ({
    id: "e1", book_id: "b1", status, page_total: pages.length, pages_accepted: 1, pages_failed: 1, coverage: {}, totals: { input_tokens: 0, output_tokens: 0, cost_usd: 0.04 },
    policy: {}, error: null, provider_stop: null, job_id: "j1", created_at: "2026-12-18T00:00:00Z", finished_at: null, job: null, has_plan: true,
    book: { logline: null, cast: [], claims: [] }, plan_omitted: [],
    pages: pages.map((s, i) => ({ page_number: i + 1, section_id: "s1", status: s, attempts: 1, beat: "b", error: null })),
  }) as unknown as EditionDetail;
const buttons = (html: string) => [...html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
/** The paid buttons of a screen (the kit's PaidButton marks its button with data-paid). */
const paid = (html: string) => buttons(html).filter((b) => b.includes("data-paid"));
/** A kit button that is off carries aria-disabled (not a disabled attribute: it stays focusable and can describe its reason). */
const isOff = (tag: string) => tag.includes('aria-disabled="true"');
/** The opening tag of the button whose text contains `text`. */
const buttonWith = (html: string, text: string) => {
  const m = [...html.matchAll(/<button\b[^>]*>((?:(?!<\/button>)[\s\S])*)<\/button>/g)].find((x) => x[1].includes(text));
  return m?.[0].match(/^<button\b[^>]*>/)?.[0] ?? "";
};
const noClaim = (html: string) => expect(html).not.toMatch(/did not start|Nothing was started|nothing was spent/i);

describe("Continue", () => {
  const render = (over: object) => renderToStaticMarkup(createElement(ContinueNext, { bookId: "b1", parts: PARTS, pending: false, refusal: null, narrow: false, onContinue: () => {}, ...over }));
  it("held: the button is off and described by the note, which takes the refusal's place without the title", () => {
    const html = render({ held: true, note: NOTE });
    expect(isOff(buttons(html)[0])).toBe(true);
    expect(buttons(html)[0]).toContain('aria-describedby="start-note"');
    expect(html).toMatch(/<div id="start-note"/);
    expect(html).toContain(START_UNSURE);
    expect(html).not.toContain("The next part did not start.");
    noClaim(html);
  });
  it("not held: the button is on and no note shows", () => {
    const html = render({});
    expect(isOff(buttons(html)[0])).toBe(false);
    expect(html).not.toContain("start-note");
  });
  it("going off on a press does not change what holds the <button>, so the keyboard keeps its place", () => {
    // the same element sits straight in the actions row, off or on: no wrapper that React would have to replace
    const actions = (html: string) => /<div class="[^"]*actions[^"]*">(<button[^>]*>)/.exec(html)?.[1];
    expect(actions(render({}))).toBeDefined();
    expect(actions(render({ held: true, note: NOTE }))).toBeDefined();
    expect(actions(render({ pending: true }))).toBeDefined();
  });
  it("the words are not live twice: the standing live region of the page says them, the box does not", () => {
    expect(render({ held: true, note: NOTE })).not.toMatch(/<div id="start-note"[^>]*role=/);
  });
  it("a refusal keeps its title and its words", () => {
    const html = render({ refusal: "No. Nothing was started and nothing was spent." });
    expect(html).toContain("The next part did not start.");
  });
  it("Continue's own reason stays while another button's request is out (nothing chosen: the button was off for that reason already)", () => {
    const none = { ...PARTS, remaining: [] } as unknown as BookParts;
    const html = render({ parts: none });
    expect(html).toContain("Choose at least one section.");
    const held = render({ parts: none, held: true, note: NOTE });
    expect(held).toContain("Choose at least one section.");
    expect(isOff(buttons(held)[0])).toBe(true);
  });
  it("a button that could be pressed has no reason line, held or not", () => {
    expect(render({ held: true, note: NOTE })).not.toContain("Choose at least one section.");
  });
  it("the note after two empty looks shows with the button on again", () => {
    const html = render({ note: { tone: "info", text: START_NONE } });
    expect(html).toContain(START_NONE);
    expect(isOff(buttons(html)[0])).toBe(false);
  });
});

describe("Generate's card", () => {
  const props = { book: BOOK, preflight: undefined, scope: null, limits: null, chooser: null, totals: null, toggle: null, button: createElement("button", null, "Generate manga"), refusal: null, wholeBlocked: false, chooserOpen: false };
  it("shows the note under the button, with no 'did not start' title", () => {
    const html = renderToStaticMarkup(createElement(EstimateCard, { ...props, note: { tone: "wait", text: START_LOADING } }));
    expect(html).toContain(START_LOADING);
    expect(html.indexOf(START_LOADING)).toBeGreaterThan(html.indexOf("Generate manga"));
    expect(html).toContain('id="start-note"');
    expect(html).not.toMatch(/<div id="start-note"[^>]*role=/);
    noClaim(html);
  });
  it("shows it in the chooser view too", () => {
    const html = renderToStaticMarkup(createElement(EstimateCard, { ...props, chooserOpen: true, chooser: createElement("ul"), note: NOTE }));
    expect(html).toContain(START_UNSURE);
  });
  it("a refusal keeps its title", () => {
    expect(renderToStaticMarkup(createElement(EstimateCard, { ...props, refusal: "Too long." }))).toContain("Generate did not start.");
  });
});

describe("Resume, Retry, Draw this page again, Approve", () => {
  const run = (state: "stopped" | "partial", status: string, over: object = {}) =>
    renderToStaticMarkup(
      createElement(RunPanel, {
        bookId: "b1", book: BOOK, edition: ed(status), state, now: 0, stopping: false, pending: null, readHref: "/x", readLabel: "Start reading", lastRead: null, readHint: null, canRead: true, narrow: false,
        resultPreflight: null, actionError: null, pageConcurrency: 4, onStop: () => {}, onResume: () => {}, onRetry: () => {}, ...over,
      }),
    );
  it("Resume drawing is off while held, and the note is in the action's place", () => {
    const on = run("stopped", "cancelled");
    expect(paid(on).length).toBe(1);
    expect(paid(on).some(isOff)).toBe(false);
    const held = run("stopped", "cancelled", { held: true, note: NOTE });
    expect(paid(held).length).toBe(1);
    expect(paid(held).every(isOff)).toBe(true);
    expect(held).toContain(START_UNSURE);
    noClaim(held);
  });
  it("Retry failed pages is off while held", () => {
    const held = run("partial", "completed_with_failures", { held: true, note: { tone: "wait", text: START_LOADING } });
    expect(paid(held).length).toBeGreaterThan(0);
    expect(paid(held).every(isOff)).toBe(true);
    expect(held).toContain(START_LOADING);
  });
  it("the server's refusal still shows as the action's error, and a note does not replace it", () => {
    const html = run("stopped", "cancelled", { actionError: "Drawing could not be resumed. No.", note: NOTE });
    expect(html).toContain("Drawing could not be resumed. No.");
    expect(html).not.toContain(START_UNSURE);
  });
  it("Stop is not held: a person can always stop a run", () => {
    const html = renderToStaticMarkup(
      createElement(RunPanel, {
        bookId: "b1", book: BOOK, edition: ed("drawing"), state: "drawing", now: 0, stopping: false, pending: null, readHref: "/x", readLabel: "r", lastRead: null, readHint: null, canRead: false, narrow: false,
        resultPreflight: null, actionError: null, pageConcurrency: 4, onStop: () => {}, onResume: () => {}, onRetry: () => {}, held: true, note: NOTE,
      }),
    );
    const stop = buttonWith(html, "Stop drawing");
    expect(stop).not.toBe("");
    expect(isOff(stop)).toBe(false);
  });
  const review = (over: object = {}) =>
    renderToStaticMarkup(createElement(PlanReview, { book: BOOK, edition: ed("awaiting_plan_review", ["pending", "pending"]), pending: null, actionError: null, narrow: false, onApprove: () => {}, onStop: () => {}, ...over }));
  it("Draw the pages (approve) is off while held, with the note; Stop stays on", () => {
    const held = review({ held: true, note: NOTE });
    expect(paid(held).length).toBe(1);
    expect(isOff(paid(held)[0])).toBe(true);
    expect(held).toContain(START_UNSURE);
    expect(review()).not.toContain(START_UNSURE);
    expect(isOff(buttonWith(held, "Stop"))).toBe(false);
    expect(isOff(paid(review())[0])).toBe(false);
  });
  it("the phone bar's Draw the pages is off while held", () => {
    const held = renderToStaticMarkup(createElement(PlanReviewBarButton, { pending: null, onApprove: () => {}, held: true }));
    expect(isOff(buttons(held)[0])).toBe(true);
    expect(isOff(buttons(renderToStaticMarkup(createElement(PlanReviewBarButton, { pending: null, onApprove: () => {} })))[0])).toBe(false);
  });
});

describe("the phone's bar says what a check is doing, for each paid button it holds", () => {
  const bar = (over: Partial<PhoneBarContentProps>) =>
    renderToStaticMarkup(
      createElement(PhoneBarContent, {
        kind: "review", book: BOOK, edition: ed("awaiting_plan_review", ["pending", "pending"]), choice: { mode: "whole", sectionIds: [], from: "", to: "" } as never, limits: { max_pdf_pages: 100, max_source_words: 50000 },
        generateButton: createElement("button", null, "Generate manga"), pending: null, onApprove: () => {}, runState: null, readHref: "/x", readLabel: "r", stopping: false, onStop: () => {}, ...over,
      }),
    );
  const PLAN = "The plan is ready: 2 pages";
  it.each([START_BAR_UNSURE, START_BAR_NONE])("Draw the pages: '%s' stands in place of the plan's sentence, in the same one line", (heldLine) => {
    expect(bar({})).toContain(PLAN);
    const html = bar({ held: true, heldLine });
    expect(html).toContain(heldLine);
    expect(html).not.toContain(PLAN);
    const line = (h: string) => [...h.matchAll(/<p class="[^"]*barStatus[^"]*"/g)].length;
    expect(line(html)).toBe(line(bar({})));
  });
  it("Generate manga: the same, over the live total", () => {
    expect(bar({ kind: "generate", edition: null, heldLine: START_BAR_UNSURE })).toContain(START_BAR_UNSURE);
  });
});

describe("Draw this page again", () => {
  // the buttons are in the beat list (Show page beats); a row is one drawn page
  const row = (held?: boolean) =>
    renderToStaticMarkup(
      createElement("ol", null, createElement(BeatRow, { bookId: "b1", editionId: "e1", page: ed("complete").pages[0], canRedraw: true, redrawing: false, onRedraw: () => {}, held })),
    );
  it("the button is off while held, and on otherwise", () => {
    expect(paid(row()).length).toBe(1);
    expect(isOff(paid(row())[0])).toBe(false);
    expect(paid(row(true)).length).toBe(1);
    expect(isOff(paid(row(true))[0])).toBe(true);
  });
  it("PagesGrid with the beats shown: every Draw this page again is off while held, on otherwise", () => {
    const grid = (held: boolean) =>
      renderToStaticMarkup(
        createElement(PagesGrid, { bookId: "b1", edition: ed("complete", ["accepted", "accepted", "accepted"]), state: "finished", sectionTitles: {}, canRedraw: true, redrawing: null, onRedraw: () => {}, held, defaultBeats: true }),
      );
    expect(paid(grid(false)).length).toBe(3);
    expect(paid(grid(false)).some(isOff)).toBe(false);
    expect(paid(grid(true)).length).toBe(3);
    expect(paid(grid(true)).every(isOff)).toBe(true);
  });
});

describe("an off paid button keeps the element it had", () => {
  it("without a reason line the kit button is not wrapped, off or on (the wrapper appears only with `why`)", () => {
    const on = renderToStaticMarkup(createElement(PaidButton, { again: "Press again.", children: "Go" }));
    const off = renderToStaticMarkup(createElement(PaidButton, { again: "Press again.", children: "Go", disabled: true, "aria-describedby": "start-note" }));
    expect(on.startsWith("<button")).toBe(true);
    expect(off.startsWith("<button")).toBe(true);
    const wrapped = renderToStaticMarkup(createElement(PaidButton, { again: "Press again.", children: "Go", disabled: true, why: "Because." }));
    expect(wrapped.startsWith("<span")).toBe(true);
  });
});

describe("the check's words have a standing live region of their own", () => {
  const regions = (html: string) => [...html.matchAll(/<p class="sr-only" role="status"[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1]);
  it("the run's line and the check's words are two regions, never run together", () => {
    const r = regions(renderToStaticMarkup(createElement(StatusRegions, { run: "Finished, but 1 page is missing", note: START_UNSURE })));
    expect(r).toEqual(["Finished, but 1 page is missing", START_UNSURE]);
  });
  it("both regions are there from the first paint, empty when there is nothing to say, so a change is announced once", () => {
    expect(regions(renderToStaticMarkup(createElement(StatusRegions, { run: "", note: null })))).toEqual(["", ""]);
    expect(regions(renderToStaticMarkup(createElement(StatusRegions, { run: "Drawing now", note: null })))).toEqual(["Drawing now", ""]);
  });
});

describe("a failed Stop shows with the check's note, never instead of it and never hidden by it", () => {
  const STOP = "Drawing could not be stopped. Bad gateway. Try again in a moment.";
  const alert = (html: string) => /<div[^>]*role="alert"[^>]*>[\s\S]*?Drawing could not be stopped/.test(html);
  it("while the run draws: the Stop error is an alert and the note is there too", () => {
    const html = renderToStaticMarkup(
      createElement(RunPanel, {
        bookId: "b1", book: BOOK, edition: ed("drawing"), state: "drawing", now: 0, stopping: false, pending: null, readHref: "/x", readLabel: "r", lastRead: null, readHint: null, canRead: false, narrow: false,
        resultPreflight: null, actionError: null, stopError: STOP, pageConcurrency: 4, onStop: () => {}, onResume: () => {}, onRetry: () => {}, held: true, note: NOTE,
      }),
    );
    expect(alert(html)).toBe(true);
    expect(html).toContain(STOP);
    expect(html).toContain(START_UNSURE);
    expect(html).toContain('id="start-note"');
  });
  it("in the plan review: the Stop error and the note are both there, and with a refusal of Draw the pages as well", () => {
    const review = (over: object) => renderToStaticMarkup(createElement(PlanReview, { book: BOOK, edition: ed("awaiting_plan_review", ["pending", "pending"]), pending: null, actionError: null, stopError: STOP, narrow: false, onApprove: () => {}, onStop: () => {}, held: true, note: NOTE, ...over }));
    const both = review({});
    expect(alert(both)).toBe(true);
    expect(both).toContain(START_UNSURE);
    const three = review({ actionError: "Drawing could not be started. No." });
    expect(three).toContain(STOP);
    expect(three).toContain("Drawing could not be started. No.");
  });
  it("no Stop error, no extra box", () => {
    const html = renderToStaticMarkup(createElement(PlanReview, { book: BOOK, edition: ed("awaiting_plan_review", ["pending", "pending"]), pending: null, actionError: null, stopError: null, narrow: false, onApprove: () => {}, onStop: () => {} }));
    expect(html).not.toContain("could not be stopped");
  });
});
