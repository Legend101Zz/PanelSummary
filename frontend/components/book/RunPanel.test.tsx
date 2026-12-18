import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, EditionDetail, EditionPageSummary, EditionStatus, PageStatus } from "@/lib/api";
import { RunBar, RunPanel, runLiveLine, type RunPanelProps, type RunState } from "./RunPanel";

const BOOK: BookDetail = {
  id: "1299c0bd0f84fc7722eeb820",
  title: "The Happy Prince and Other Tales",
  author: "Oscar Wilde",
  status: "parsed",
  error: null,
  page_count: 68,
  word_count: 16159,
  section_count: 5,
  parser: "pymupdf",
  parse_job_id: null,
  created_at: "2026-12-18T00:00:00Z",
  sections: [],
};

/** An edition of `statuses.length` pages, page n having statuses[n - 1]. */
function edition(status: EditionStatus, statuses: PageStatus[], over: Partial<EditionDetail> = {}): EditionDetail {
  const pages: EditionPageSummary[] = statuses.map((s, i) => ({
    page_number: i + 1,
    section_id: "s1",
    status: s,
    attempts: 1,
    beat: "",
    error: s === "failed" ? "MAX_SUBMITS: rejected on every submit" : null,
  }));
  return {
    id: "8bd807c518ebcbba9dc61bee",
    book_id: BOOK.id,
    status,
    page_total: statuses.length,
    pages_accepted: statuses.filter((s) => s === "accepted").length,
    pages_failed: statuses.filter((s) => s === "failed").length,
    coverage: {},
    totals: { input_tokens: 0, output_tokens: 0, cost_usd: 0 },
    policy: {},
    error: null,
    provider_stop: null,
    job_id: null,
    created_at: "2026-12-18T00:00:00Z",
    finished_at: null,
    job: null,
    pages,
    has_plan: statuses.length > 0,
    ...over,
  } as unknown as EditionDetail;
}

const A = "accepted" as const;
const P = "pending" as const;
const D = "drawing" as const;
const F = "failed" as const;

function panel(state: RunState, e: EditionDetail, over: Partial<RunPanelProps> = {}) {
  const page1 = e.pages.some((p) => p.page_number === 1 && p.status === "accepted");
  const props: RunPanelProps = {
    bookId: BOOK.id,
    book: BOOK,
    edition: e,
    state,
    now: Date.parse("2026-12-18T00:20:00Z"),
    stopping: false,
    pending: null,
    readHref: `/books/${BOOK.id}/read?edition=${e.id}&page=1`,
    readLabel: "Start reading",
    lastRead: null,
    readHint: null,
    canRead: page1,
    narrow: false,
    resultPreflight: null,
    actionError: null,
    pageConcurrency: 4,
    onStop: () => {},
    onResume: () => {},
    onRetry: () => {},
    ...over,
  };
  return renderToStaticMarkup(createElement(RunPanel, props));
}

function bar(e: EditionDetail, canRead: boolean) {
  return renderToStaticMarkup(
    createElement(RunBar, { edition: e, canRead, readHref: `/books/${BOOK.id}/read?edition=${e.id}&page=1`, readLabel: "Read it now", stopping: false, pending: null, onStop: () => {} }),
  );
}

describe("the phone run bar (Stop never shares the bar before page 1)", () => {
  it("before page 1: the line and the turned-off button only, no Stop drawing", () => {
    const html = bar(edition("drawing", [D, D, D, D, P, P, P, P]), false);
    expect(html).toContain("Page 1 not drawn yet");
    expect(html).not.toContain("Stop drawing");
  });
  it("during planning (no pages yet): no Stop drawing in the bar", () => {
    expect(bar(edition("planning", [], { has_plan: false }), false)).not.toContain("Stop drawing");
  });
  it("page 1 ready: the read button and Stop drawing side by side", () => {
    const html = bar(edition("drawing", [A, A, D, D, P, P, P, P]), true);
    expect(html).toContain("Read it now");
    expect(html).toContain("Stop drawing");
  });
  it("the bar's line is not a second live region (the page announces the change once)", () => {
    const html = bar(edition("drawing", [A, A, D, D, P, P, P, P]), true);
    expect(html).not.toContain('role="status"');
    expect(html).toMatch(/<p[^>]*aria-hidden="true"[^>]*>Page 1 is ready/);
  });
});

describe("RunPanel", () => {
  it("phone, before page 1: Stop drawing stays in the page body", () => {
    expect(panel("drawing", edition("drawing", [D, D, D, D, P, P, P, P]), { narrow: true })).toContain("Stop drawing");
    expect(panel("drawing", edition("planning", [], { has_plan: false }), { narrow: true })).toContain("Stop drawing");
  });
  it("phone, page 1 ready: Stop drawing is in the bar, not in the body", () => {
    expect(panel("drawing", edition("drawing", [A, A, D, D, P, P, P, P]), { narrow: true })).not.toContain("Stop drawing");
    expect(panel("ready1", edition("drawing", [A, A, D, D, P, P, P, P]), { narrow: true })).not.toContain("Stop drawing");
  });
  it("desktop: Stop drawing is in the body before and after page 1", () => {
    expect(panel("drawing", edition("drawing", [D, D, D, D, P, P, P, P]))).toContain("Stop drawing");
    expect(panel("drawing", edition("drawing", [A, A, D, D, P, P, P, P]))).toContain("Stop drawing");
  });
  it("the run headline is a heading", () => {
    expect(panel("drawing", edition("drawing", [D, D, D, D, P, P, P, P]))).toMatch(/<h2[^>]*>Drawing/);
  });

  it("run failed with a known reason: stage and reason in one sentence", () => {
    const e = edition("failed", [], { has_plan: false, error: "plan: the request timed out after 600 s" });
    expect(panel("run-failed", e)).toContain("The run failed while planning the pages: the model took too long to answer.");
  });
  it("run failed with an unknown reason: the stage only; the raw text stays behind Technical detail", () => {
    const raw = "RuntimeError: plan failed after 2 attempts: odd text";
    const html = panel("run-failed", edition("failed", [], { has_plan: false, error: raw }));
    expect(html).toContain("The run failed while planning the pages.");
    expect(html).toContain("Technical detail");
    expect(html).not.toContain("The run failed while planning the pages: ");
  });

  it("partial: the only lowercase 'could not be drawn' is the run note's; the disclosure says missing", () => {
    const html = panel("partial", edition("completed_with_failures", [A, A, A, A, A, A, F, F]));
    // visible text only (the kit's tone strip says it in its aria-label, which is not text on the page)
    const text = html.replace(/<[^>]*>/g, " ");
    expect(text.match(/could not be drawn/g)?.length).toBe(1);
    expect(html).toContain("Why these pages are missing");
  });

  it("provider stop: a phone leaves the note's title out (the sentence and the icon stay)", () => {
    const stop = { code: "PROVIDER_LIMIT", type: "rate_limit_error", http_status: 429, message: "usage limit exceeded (2056)", at: "2026-12-18T00:18:00Z", stage: "drawing", page: 7 };
    const e = edition("failed", [A, A, A, A, A, A, P, P], { provider_stop: stop } as unknown as Partial<EditionDetail>);
    const desktop = panel("stopped", e);
    const phone = panel("stopped", e, { narrow: true });
    expect(desktop).toContain("MiniMax stopped the drawing: usage limit reached.");
    expect(phone).not.toContain("MiniMax stopped the drawing: usage limit reached.");
    expect(phone).toContain("Nothing more was sent");
  });

  it("stopped: says how long the run took when the time is known", () => {
    const e = edition("cancelled", [A, A, A, A, A, A, F, P], { active_seconds: 1380 } as unknown as Partial<EditionDetail>);
    expect(panel("stopped", e)).toContain("Took 23 min");
  });
});

describe("runLiveLine (the page's one polite live region)", () => {
  it("says Page 1 is ready when page 1 arrives, and the headline while drawing", () => {
    const e = edition("drawing", [A, A, D, D, P, P, P, P]);
    expect(runLiveLine("ready1", e, false)).toBe("Page 1 is ready.");
    expect(runLiveLine("ready1", e, true)).toBe("Stopping after the pages in progress");
    expect(runLiveLine("drawing", edition("drawing", [D, D, D, D, P, P, P, P]), false)).toMatch(/^Drawing/);
  });
  it("says the plan is ready in the review state, and how the run ended", () => {
    expect(runLiveLine("review", edition("awaiting_plan_review", [P, P, P, P, P, P, P, P]), false)).toBe("The plan is ready: 8 pages");
    expect(runLiveLine("finished", edition("complete", [A, A]), false)).toBe("All 2 pages are drawn");
    expect(runLiveLine("stopped", edition("cancelled", [A, A, P, P]), false)).toBe("Stopped at 2 of 4 pages");
    expect(runLiveLine("partial", edition("completed_with_failures", [A, A, F, F]), false)).toBe("Finished, but 2 pages are missing");
  });
  it("leaves a failure to its alert note (one announcement per change)", () => {
    expect(runLiveLine("run-failed", edition("failed", [], { has_plan: false, error: "x" }), false)).toBe("");
    expect(panel("run-failed", edition("failed", [], { has_plan: false, error: "x" }))).toContain('role="alert"');
  });
  it("the run panel holds no polite live region of its own (the page's one region announces)", () => {
    for (const [state, e] of [
      ["drawing", edition("drawing", [D, D, P, P])],
      ["ready1", edition("drawing", [A, D, P, P])],
      ["stopped", edition("cancelled", [A, A, P, P])],
      ["partial", edition("completed_with_failures", [A, A, F, F])],
      ["finished", edition("complete", [A, A])],
    ] as [RunState, EditionDetail][]) {
      expect(panel(state, e)).not.toContain('role="status"');
    }
  });
});
