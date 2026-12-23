import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, EditionDetail, EditionPageSummary, EditionStatus, PageStatus } from "@/lib/api";
import { isActive } from "@/lib/api";
import { WHOLE_BOOK } from "./bookLogic";
import { bookPageState } from "./pageState";
import { PhoneBarContent, type PhoneBarContentProps } from "./PhoneBarContent";
import { phoneBar, type PhoneBarInput, type PhoneBarKind } from "./phoneBar";
import type { RunState } from "./RunPanel";
import type { HeroState } from "./Volume";

// The paid actions: a press starts a run that costs money. Only the chooser ("Generate manga") and the plan review ("Draw
// the pages") may have one in the phone bar.
const PAID = ["Generate manga", "Draw the pages", "Resume drawing", "Try again", "Retry failed pages", "Continue with the next section", "Draw page"];
const READ = /^(Read the|Read it now|Start reading|Continue from page)/;

const STATES: HeroState[] = ["before", "choose", "review", "drawing", "ready1", "stopped", "partial", "finished", "unreadable", "run-failed", "reading", "loading", "queued", "ink"];
/** The states of a book with no edition (the page has none to show). */
const NO_EDITION = new Set<HeroState>(["before", "choose", "unreadable", "reading", "loading", "ink"]);
const RUN = new Set<HeroState>(["queued", "drawing", "ready1", "stopped", "partial", "finished", "run-failed"]);
const GENERATE = new Set<HeroState>(["before", "choose", "reading"]);

/** Every state x narrow/wide x canRead x active x awaiting the review (with or without an edition as the state has it). */
function everyInput(): PhoneBarInput[] {
  const out: PhoneBarInput[] = [];
  for (const state of STATES)
    for (const narrow of [true, false])
      for (const canRead of [true, false])
        for (const active of [true, false])
          for (const awaiting of [true, false]) out.push({ narrow, state, hasEdition: !NO_EDITION.has(state), awaiting, active, canRead });
  return out;
}
const tag = (i: PhoneBarInput) => JSON.stringify(i);

describe("phoneBar: the rule, across every input", () => {
  const all = everyInput();

  it("covers every state, both layouts and every flag", () => {
    expect(all).toHaveLength(STATES.length * 16);
  });

  it("(a) a wide screen has no bar", () => {
    for (const i of all.filter((x) => !x.narrow)) expect(phoneBar(i), tag(i)).toMatchObject({ show: false, kind: "none" });
  });

  it("a bar shows exactly when it has something to hold", () => {
    for (const i of all) {
      const b = phoneBar(i);
      expect(b.show, tag(i)).toBe(b.kind !== "none");
    }
  });

  it("(b) the bar holds a paid action only while choosing (Generate) and while the plan waits (Draw the pages)", () => {
    for (const i of all) {
      const { kind } = phoneBar(i);
      if (kind === "generate") expect(i.state, tag(i)).toBe("choose");
      if (kind === "review") expect(i.awaiting && i.hasEdition, tag(i)).toBe(true);
    }
  });

  it("(c) with something to read, a run state on a phone always has the bar: Read and Stop while active, Read after", () => {
    for (const i of all.filter((x) => x.narrow && x.hasEdition && !x.awaiting && RUN.has(x.state) && x.canRead)) {
      expect(phoneBar(i), tag(i)).toMatchObject({ show: true, kind: i.active ? "run" : "read" });
    }
  });

  it("(d) before page 1 of an active run the bar holds the turned-off button only", () => {
    for (const i of all.filter((x) => x.narrow && x.hasEdition && !x.awaiting && RUN.has(x.state) && x.active && !x.canRead)) {
      expect(phoneBar(i), tag(i)).toMatchObject({ show: true, kind: "before-page-1" });
    }
  });

  it("(e) exactly one place has Generate manga in each layout: the body or the bar, never both", () => {
    for (const i of all) {
      const b = phoneBar(i);
      const places = (b.generate === "body" ? 1 : 0) + (b.show && b.kind === "generate" ? 1 : 0);
      expect(places, tag(i)).toBe(GENERATE.has(i.state) ? 1 : 0);
      expect(b.generate === "bar", tag(i)).toBe(b.kind === "generate");
    }
  });

  it("choosing on a phone puts Generate in the bar; everywhere else it stays in the body", () => {
    expect(phoneBar({ narrow: true, state: "choose", hasEdition: false, awaiting: false, active: false, canRead: false })).toEqual({ show: true, kind: "generate", generate: "bar" });
    expect(phoneBar({ narrow: false, state: "choose", hasEdition: false, awaiting: false, active: false, canRead: false })).toEqual({ show: false, kind: "none", generate: "body" });
    expect(phoneBar({ narrow: true, state: "before", hasEdition: false, awaiting: false, active: false, canRead: false })).toEqual({ show: false, kind: "none", generate: "body" });
    expect(phoneBar({ narrow: true, state: "reading", hasEdition: false, awaiting: false, active: false, canRead: false })).toEqual({ show: false, kind: "none", generate: "body" });
  });

  it("nothing to read after a run: no bar (a run that failed before page 1, or ended with no page drawn)", () => {
    for (const state of ["stopped", "partial", "finished", "run-failed"] as HeroState[]) {
      expect(phoneBar({ narrow: true, state, hasEdition: true, awaiting: false, active: false, canRead: false }).show).toBe(false);
    }
  });
});

// ---- the JSX the page builds from each kind -------------------------------------------------------------------------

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

function edition(status: EditionStatus, statuses: PageStatus[], over: Partial<EditionDetail> = {}): EditionDetail {
  const pages: EditionPageSummary[] = statuses.map((s, i) => ({ page_number: i + 1, section_id: "s1", status: s, attempts: 1, beat: "", error: s === "failed" ? "MAX_SUBMITS" : null }));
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
const STOP = { code: "PROVIDER_LIMIT", type: "rate_limit_error", message: "usage limit exceeded (2056)", stage: "drawing", page: 7 } as unknown as EditionDetail["provider_stop"];

/** The controls in rendered markup: their words, and whether a tap does anything. */
function controls(html: string): { text: string; enabled: boolean }[] {
  return Array.from(html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/g)).map((m) => ({
    text: m[3].replace(/<[^>]*>/g, "").trim(),
    enabled: !/aria-disabled="true"/.test(m[2]) && !/\sdisabled(=|\s|$)/.test(m[2]),
  }));
}
const paidIn = (html: string) => PAID.filter((p) => html.replace(/<[^>]*>/g, " ").includes(p));

/** Renders what the page puts in the bar, the way the page does: phoneBar picks the kind from the page's own inputs. */
function render(kind: Exclude<PhoneBarKind, "none">, e: EditionDetail | null, runState: RunState | null, stopping = false) {
  const props: PhoneBarContentProps = {
    kind,
    book: BOOK,
    edition: e,
    choice: WHOLE_BOOK,
    limits: { max_pdf_pages: 100, max_source_words: 17500 },
    // the page's one Generate button stands here (the page builds it; its words are pinned by hooks.test.ts)
    generateButton: createElement("button", { type: "button" }, "Generate manga"),
    pending: null,
    onApprove: () => {},
    runState,
    readHref: `/books/${BOOK.id}/read?edition=8bd807c518ebcbba9dc61bee&page=1`,
    readLabel: "Read the drawn pages",
    stopping,
    onStop: () => {},
  };
  return renderToStaticMarkup(createElement(PhoneBarContent, props));
}

/** Real editions in every run state, as the seeds and the API make them. */
const SCENARIOS: [string, EditionDetail][] = [
  ["planning, no plan yet", edition("planning", [], { has_plan: false })],
  ["drawing, before page 1", edition("drawing", [D, D, D, D, P, P, P, P])],
  ["drawing, page 1 drawn", edition("drawing", [A, A, D, D, P, P, P, P])],
  ["stopped by the reader", edition("cancelled", [A, A, A, A, A, A, P, P])],
  ["stopped before page 1", edition("cancelled", [P, P, P, P])],
  ["provider stop", edition("failed", [A, A, A, A, A, A, P, P], { provider_stop: STOP })],
  ["provider stop before page 1", edition("failed", [P, P, P, P], { provider_stop: STOP })],
  ["failed with pages", edition("failed", [A, A, A, P], { error: "draw: boom" })],
  ["failed before any page", edition("failed", [], { has_plan: false, error: "plan: boom" })],
  ["partial", edition("completed_with_failures", [A, A, A, A, A, A, F, F])],
  ["partial, no page drawn", edition("completed_with_failures", [F, F])],
  ["finished", edition("complete", [A, A, A, A, A, A])],
];

describe("PhoneBarContent: what the bar holds in each kind (static render)", () => {
  it("choose: the live total and Generate manga, no other paid button", () => {
    const html = render("generate", null, null);
    expect(paidIn(html)).toEqual(["Generate manga"]);
  });

  it("review: one line and Draw the pages, no other paid button", () => {
    const html = render("review", edition("awaiting_plan_review", [P, P, P, P]), null);
    expect(paidIn(html)).toEqual(["Draw the pages"]);
    expect(controls(html).filter((c) => c.enabled).map((c) => c.text)).toEqual(["Draw the pages"]);
  });

  for (const [name, e] of SCENARIOS) {
    for (const firstPageJustArrived of [false, true]) {
      const state = bookPageState(BOOK, e, { choosing: false, firstPageJustArrived }) as RunState;
      const active = isActive(e.status);
      const accepted = e.pages.filter((p) => p.status === "accepted").length;
      const page1 = e.pages.some((p) => p.page_number === 1 && p.status === "accepted");
      // the page's own rule (page.tsx): page 1 is drawn, or the run has ended with drawn pages
      const canRead = page1 || (!active && accepted > 0);
      if (firstPageJustArrived && !(active && page1)) continue; // the moment only comes with page 1 of a running edition
      const bar = phoneBar({ narrow: true, state, hasEdition: true, awaiting: false, active, canRead });
      it(`${name} (${state}): ${bar.kind}`, () => {
        if (canRead) expect(bar.show).toBe(true);
        if (bar.kind === "none") return;
        for (const stopping of [false, true]) {
          const html = render(bar.kind, e, state, stopping);
          expect(paidIn(html), html).toEqual([]);
          const on = controls(html).filter((c) => c.enabled);
          if (bar.kind === "before-page-1") expect(on).toEqual([]);
          if (bar.kind === "read") expect(on.map((c) => READ.test(c.text))).toEqual([true]);
          if (bar.kind === "run") {
            expect(on.length).toBeGreaterThanOrEqual(1);
            expect(on.every((c) => READ.test(c.text) || c.text === "Stop drawing"), JSON.stringify(on)).toBe(true);
            expect(on.some((c) => c.text === "Stop drawing")).toBe(!stopping);
          }
        }
      });
    }
  }
});
