import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, EditionDetail, EditionPageSummary, EditionStatus, PageStatus } from "@/lib/api";
import { isActive } from "@/lib/api";
import { phoneBar } from "./phoneBar";
import { RunBar, RunPanel, runLiveLine, type RunPanelProps, type RunState } from "./RunPanel";
import { BAR_PROVIDER_STOP } from "@/lib/words";
import paidStyles from "@/components/ui/PaidButton.module.css";

/** PaidButton's own line region while it shows nothing: empty and hidden (PaidButton.module.css: line, hidden). */
const EMPTY_PAID_LINE = `<span role="status" class="${paidStyles.line} ${paidStyles.hidden}"></span>`;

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
  owner_handle: "sample_owner", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true,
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

/** The phone bar of a run, as the page builds it: phoneBar picks the kind, RunBar draws it. */
function bar(e: EditionDetail, canRead: boolean, state: RunState = "drawing", readLabel = "Read it now") {
  const { kind } = phoneBar({ narrow: true, state, hasEdition: true, awaiting: false, active: isActive(e.status), canRead });
  if (kind !== "before-page-1" && kind !== "run" && kind !== "read") throw new Error(`no run bar for ${e.status} (${kind})`);
  return renderToStaticMarkup(
    createElement(RunBar, { kind, edition: e, state, readHref: `/books/${BOOK.id}/read?edition=${e.id}&page=1`, readLabel, stopping: false, pending: null, onStop: () => {} }),
  );
}

const controls = (html: string) => html.match(/<(a|button)\b/g)?.length ?? 0;
// the bar's one control is the free read link (a link to the reader), so it cannot be a paid button
const onlyReadLink = (html: string) => controls(html) === 1 && !/<button\b/.test(html) && /<a\b[^>]*href="\/books\/[0-9a-f]+\/read\?edition=/.test(html);

describe("the phone bar after a run ends (it stays, with one free button)", () => {
  it("stopped: the line and the read button across the row; no Stop, no paid button; not orange (Resume drawing is)", () => {
    const html = bar(edition("cancelled", [A, A, A, A, A, A, P, P]), true, "stopped", "Read the 6 drawn pages");
    expect(html).toContain("Read the 6 drawn pages");
    expect(html).toContain("Stopped at 6 of 8 pages.");
    expect(html).not.toMatch(/Stop drawing|Stopping/);
    expect(onlyReadLink(html)).toBe(true);
    expect(controls(html)).toBe(1);
    expect(html).not.toMatch(/class="[^"]*primary/);
  });
  it("provider stop and a failure with pages: the same one free button", () => {
    const stop = { code: "PROVIDER_LIMIT", type: "rate_limit_error", message: "usage limit exceeded (2056)", stage: "drawing", page: 7 };
    const ps = bar(edition("failed", [A, A, A, A, A, A, P, P], { provider_stop: stop } as unknown as Partial<EditionDetail>), true, "stopped", "Read the 6 drawn pages");
    expect(onlyReadLink(ps)).toBe(true);
    const fail = bar(edition("failed", [A, A, A, P], { error: "draw: boom" }), true, "stopped", "Read the 3 drawn pages");
    expect(onlyReadLink(fail)).toBe(true);
    expect(fail).toContain("Stopped with an error while drawing the pages.");
  });
  it("after a MiniMax stop the bar says one short line", () => {
    const stop = { code: "PROVIDER_LIMIT", type: "rate_limit_error", message: "usage limit exceeded (2056)", stage: "drawing", page: 7 };
    const e = edition("failed", [A, A, A, A, A, A, P, P], { provider_stop: stop } as unknown as Partial<EditionDetail>);
    expect(BAR_PROVIDER_STOP).toBe("MiniMax stopped the drawing.");
    const html = bar(e, true, "stopped", "Read the 6 drawn pages");
    expect(html).toContain(`>${BAR_PROVIDER_STOP}<`);
    expect(html).not.toContain("usage limit");
    // the phone's body puts the buttons above the note, so Resume drawing sits well clear of the bar
    const phone = panel("stopped", e, { narrow: true });
    expect(phone.indexOf("Resume drawing")).toBeGreaterThan(-1);
    expect(phone.indexOf("Resume drawing")).toBeLessThan(phone.indexOf("Nothing more was sent"));
    // everywhere else the note still comes first
    expect(panel("stopped", e).indexOf("Nothing more was sent")).toBeLessThan(panel("stopped", e).indexOf("Resume drawing"));
    const plain = edition("cancelled", [A, A, A, A, A, A, P, P]);
    const plainPhone = panel("stopped", plain, { narrow: true });
    expect(plainPhone.indexOf("Resume drawing")).toBeGreaterThan(plainPhone.indexOf("You stopped"));
  });
  it("a reader's view of a stopped book never carries a provider word (the server withholds provider_stop; the bar also checks)", () => {
    const stop = { code: "PROVIDER_LIMIT", type: "rate_limit_error", message: "usage limit exceeded (2056)", stage: "drawing", page: 7 };
    const e = edition("failed", [A, A, A, A, A, A, P, P], { provider_stop: stop, reduced: true } as unknown as Partial<EditionDetail>);
    expect(bar(e, true, "stopped", "Read the 6 drawn pages")).not.toMatch(/MiniMax/);
  });
  it("partial and finished: the read button is the orange main action", () => {
    for (const [state, e] of [
      ["partial", edition("completed_with_failures", [A, A, A, A, A, A, F, F])],
      ["finished", edition("complete", [A, A])],
    ] as [RunState, EditionDetail][]) {
      const html = bar(e, true, state, "Start reading");
      expect(html).toContain("Start reading");
      expect(controls(html)).toBe(1);
      expect(onlyReadLink(html)).toBe(true);
      expect(html).toMatch(/class="[^"]*primary/);
    }
  });
});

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
  it("phone, before page 1: Stop drawing stays in the page body, first (directly under the hero, above the headline)", () => {
    for (const e of [edition("drawing", [D, D, D, D, P, P, P, P]), edition("planning", [], { has_plan: false })]) {
      const html = panel("drawing", e, { narrow: true });
      expect(html).toContain("Stop drawing");
      expect(html.indexOf("Stop drawing")).toBeLessThan(html.indexOf("<h2"));
    }
  });
  it("phone, after the run: no read button in the body (it is in the bar); the paid buttons stay in the body", () => {
    const stopped = panel("stopped", edition("cancelled", [A, A, A, A, A, A, P, P]), { narrow: true });
    expect(stopped).toContain("Resume drawing");
    expect(stopped).not.toContain("drawn pages");
    const partial = panel("partial", edition("completed_with_failures", [A, A, A, A, A, A, F, F]), { narrow: true });
    expect(partial).toMatch(/Retry failed/);
    expect(partial).not.toContain("Start reading");
    expect(panel("finished", edition("complete", [A, A]), { narrow: true })).not.toContain("Start reading");
  });
  it("desktop, after the run: the read button stays in the body", () => {
    expect(panel("stopped", edition("cancelled", [A, A, A, A, A, A, P, P]))).toContain("Read the 6 drawn pages");
    expect(panel("partial", edition("completed_with_failures", [A, A, A, A, A, A, F, F]))).toContain("Start reading");
    expect(panel("finished", edition("complete", [A, A]))).toContain("Start reading");
  });
  it("run failed at the usage limit: the note names the button that is shown (Try again), never Resume", () => {
    const html = panel("run-failed", edition("failed", [], { has_plan: false, error: "plan: insufficient_quota (2056)" })).replace(/<[^>]*>/g, " ");
    expect(html).not.toMatch(/press Resume/i);
    expect(html).toContain("Try again");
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

  it("partial with no page drawn: what happened and what the button does, and nothing about a story or drawn pages", () => {
    const text = (statuses: PageStatus[]) => panel("partial", edition("completed_with_failures", statuses)).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    const none = text([F, F, F]);
    expect(none).toContain("0 of 3 pages are drawn. 3 pages could not be drawn.");
    expect(none).toContain("Pages 1, 2 and 3 are missing.");
    expect(none).toContain("Retry failed pages tries the missing pages again.");
    expect(none).not.toMatch(/The story still reads|pages that are drawn stay/);
    // with one page there is something to read, and something that stays
    const one = text([A, F, F]);
    expect(one).toContain("Pages 2 and 3 are missing. The story still reads, with a gap.");
    expect(one).toContain("tries the missing pages again. The pages that are drawn stay as they are.");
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
      // a paid button's own "Press again" region (PaidButton: its line, hidden) is empty until a press of it is refused: it
      // announces no run change. Only that exact region is taken out: any other status region still fails.
      expect(panel(state, e).split(EMPTY_PAID_LINE).join("")).not.toContain('role="status"');
    }
  });
  it("(the filter above takes out only PaidButton's own empty line region)", () => {
    expect(EMPTY_PAID_LINE).toMatch(/^<span role="status" class="\S*line\S* \S*hidden\S*"><\/span>$/);
    expect(panel("stopped", edition("cancelled", [A, A, P, P]))).toContain(EMPTY_PAID_LINE);
    for (const other of ['<span role="status"></span>', '<span role="status" class="x"></span>', '<div role="status" class="x"></div>', `<span role="status" class="${paidStyles.line}"></span>`]) {
      expect(other.split(EMPTY_PAID_LINE).join("")).toContain('role="status"');
    }
  });
});

describe("Keep private in the run panel (B3BookFinishedPhone, B4ShareBook)", () => {
  const KP = createElement("div", { "data-kp": "" }, "Keep private");
  it("finished: right after the read button and before the run summary", () => {
    const html = panel("finished", edition("complete", [A, A], { finished_at: "2026-12-18T00:12:00Z" }), { canRead: true, keepPrivate: KP });
    const read = html.indexOf("Start reading");
    const kp = html.indexOf("data-kp");
    const summary = html.indexOf("Took ");
    expect(read).toBeGreaterThan(-1);
    expect(kp).toBeGreaterThan(read);
    expect(summary).toBeGreaterThan(kp);
  });
  it("finished with a saved place: Continue from page N, its hint, then Keep private, then the summary", () => {
    const html = panel("finished", edition("complete", [A, A], { finished_at: "2026-12-18T00:12:00Z" }), {
      canRead: true,
      readLabel: "Continue from page 2",
      readHint: "Your place is saved in this browser only.",
      keepPrivate: KP,
    });
    const read = html.indexOf("Continue from page 2");
    const hint = html.indexOf("Your place is saved in this browser only.");
    const kp = html.indexOf("data-kp");
    const summary = html.indexOf("Took ");
    expect(read).toBeGreaterThan(-1);
    expect(hint).toBeGreaterThan(read);
    expect(kp).toBeGreaterThan(hint);
    expect(summary).toBeGreaterThan(kp);
  });
  it("finished on a phone (the read button is in the bar): it is the first thing in the body, before the summary", () => {
    const html = panel("finished", edition("complete", [A, A], { finished_at: "2026-12-18T00:12:00Z" }), { canRead: true, narrow: true, keepPrivate: KP });
    expect(html.indexOf("data-kp")).toBeGreaterThan(-1);
    expect(html.indexOf("data-kp")).toBeLessThan(html.indexOf("Took "));
  });
  it("is not drawn by the panel in any other state (the page puts it there for partial, and it is not shown while drawing, stopped or failed)", () => {
    for (const [state, e] of [
      ["drawing", edition("drawing", [A, D, P])],
      ["stopped", edition("cancelled", [A, P, P])],
      ["partial", edition("completed_with_failures", [A, F])],
      ["run-failed", edition("failed", [])],
    ] as [RunState, EditionDetail][]) {
      expect(panel(state, e, { keepPrivate: KP }), state).not.toContain("data-kp");
    }
  });
});

describe("the run's summary holds the place of its estimate comparison while the estimate is on its way", () => {
  const done = () => edition("complete", [A, A, A], { finished_at: "2026-12-18T00:20:00Z", totals: { input_tokens: 1, output_tokens: 1, cost_usd: 0.4 } } as Partial<EditionDetail>);
  it("pending: an aria-hidden reserve box with no control, in the summary panel", () => {
    const html = panel("finished", done(), { resultPending: true } as Partial<RunPanelProps>);
    const hold = /<div[^>]*data-reserve="result"[^>]*>/.exec(html)?.[0] ?? "";
    expect(hold).toContain('aria-hidden="true"');
    expect(html).not.toContain("The estimate and the result");
  });
  it("not pending and no estimate (it failed, or this is a reader): no box and no gap", () => {
    expect(panel("finished", done(), { resultPending: false } as Partial<RunPanelProps>)).not.toContain('data-reserve="result"');
    expect(panel("finished", done())).not.toContain('data-reserve="result"');
  });
  it("is as tall as the closed comparison: 44 px", () => {
    const css = readFileSync(new URL("./Book.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.resultHold \{[^}]*min-height: 44px/);
  });
});
