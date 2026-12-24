import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, BookParts, EditionDetail, EditionPageSummary, EditionStatus, FreeStart, FreeState, PageStatus, Preflight } from "@/lib/api";
import { isActive } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { backAt } from "@/lib/localTime";
import { MeProvider, type MeState } from "@/lib/me";
import { BookHero } from "./BookHero";
import { ContinueNext } from "./Parts";
import { EstimateCard } from "./EstimateCard";
import { BeforeGenerate, FreeReason, InLine, OutOfInk, WhoPays, wordsOf, type FreeView } from "./FreePages";
import type { FreeBlock } from "./freeLogic";
import { PagesGrid } from "./PagesGrid";
import { PlanReview } from "./PlanReview";
import { BarReason, PhoneBarContent } from "./PhoneBarContent";
import { RunBar, RunPanel, runLiveLine, type RunPanelProps, type RunState } from "./RunPanel";
import { VisitorBook } from "./VisitorBook";
import { WHOLE_BOOK } from "./bookLogic";
import { bookPageState } from "./pageState";
import { phoneBar } from "./phoneBar";

// Every row of the table of words in the plan (step 3b, Task 6), drawn in its state. The day ends at 00:00 UTC; the reader of these tests is in UTC or
// wherever the machine is, so the time itself is only matched by its shape (lib/localTime.test.ts proves the time).
const RESET = "2026-12-23T00:00:00Z";
const NOW = Date.parse("2026-12-22T18:00:00Z");
const BACK = String.raw`(today|tomorrow) at \d{1,2}:\d{2}( am| pm)?`;

/** "today", or "now" where the day of the tests ends on the reader's own today. */
const DAY = backAt(RESET, new Date(NOW)).startsWith("today") ? "now" : "today";
const SHARED = DAY === "now" ? "it is used up for now" : "today's is gone";

const free = (over: Partial<FreeState> = {}): FreeState => ({ limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: RESET, ...over });
const view = (over: Partial<FreeView> = {}): FreeView => ({ state: free(), block: null, now: NOW, said: false, ...over });
const block = (code: FreeBlock["code"], over: Partial<FreeBlock> = {}): FreeBlock => ({ code, message: null, resetsAt: code === "FREE_PAGES_OUT" || code === "ONE_RUN" || code === "CLOSED" ? null : RESET, times: null, ...over });

const BOOK = {
  id: "1299c0bd0f84fc7722eeb820", title: "The Happy Prince", author: "Oscar Wilde", status: "parsed", error: null, page_count: 68, word_count: 16159, section_count: 1, parser: "pymupdf", parse_job_id: null,
  created_at: "2026-12-18T00:00:00Z", owner_handle: "sample", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true, sections: [{ id: "s1", title: "One", page_start: 1, page_end: 9, word_count: 900 }],
} as unknown as BookDetail;
const start = (over: Partial<FreeStart> = {}): FreeStart => ({ pages: 6, can_start: true, code: null, message: null, resets_at: null, ...over });
const preflight = (over: Partial<Preflight> = {}): Preflight =>
  ({
    book_id: BOOK.id, scope: null, pdf_pages: 68, source_words: 16159, sections: 1, estimated_manga_pages: { low: 12, high: 24 }, estimated_cost_usd: { low: 0.4, high: 1.2, basis: "Pi catalog estimate, not a bill.", basis_short: "Estimate at MiniMax-M3 rates, not a bill." },
    estimated_minutes: { first_page: { low: 2, high: 6 }, total: { low: 5, high: 58 } }, limits: { max_pdf_pages: 75, max_source_words: 17500 }, within_limits: true, blocking_reasons: [], free: start(), ...over,
  }) as Preflight;

const A = "accepted" as const, P = "pending" as const, F = "failed" as const, D = "drawing" as const;
function edition(status: EditionStatus, statuses: PageStatus[], over: Partial<EditionDetail> = {}): EditionDetail {
  const pages: EditionPageSummary[] = statuses.map((s, i) => ({ page_number: i + 1, section_id: "s1", status: s, attempts: 1, beat: "A beat.", error: s === "failed" ? "MAX_SUBMITS: rejected on every submit" : null }));
  return {
    id: "8bd807c518ebcbba9dc61bee", book_id: BOOK.id, status, page_total: statuses.length, pages_accepted: 0, pages_failed: 0, coverage: {}, totals: { input_tokens: 0, output_tokens: 0, cost_usd: 0.42 }, policy: {}, error: null, provider_stop: null,
    job_id: "j", created_at: "2026-12-22T17:00:00Z", finished_at: null, job: { created_at: "2026-12-22T17:00:00Z" }, pages, has_plan: statuses.length > 0, lane: "free", queue: null, failed_stage: null, ...over,
  } as unknown as EditionDetail;
}
const stop = (code: string, resets_at: string | null = null) => ({ provider_stop: { code, at: "2026-12-22T17:30:00Z", stage: "drawing", page: 5, resets_at }, failed_stage: "drawing" }) as Partial<EditionDetail>;

const me = (role: "owner" | "member") =>
  ({ status: "ready", user: { id: "u1", name: "Sample", handle: "sample", email: "reader@example.test", role, default_visibility: "public", welcomed: true, handle_can_change_on: null }, signup: "open", google: true, canMake: true, making: "open", canDelete: true, refresh: async () => {} }) as MeState;
const draw = (el: ReactNode, role: "owner" | "member" = "member") => renderToStaticMarkup(createElement(MeProvider, { value: me(role) }, el));
/** What a person reads: the tags out, the invisible reserves and the decoration (aria-hidden) with them. */
function said(html: string): string {
  let out = html;
  for (;;) {
    const m = /<(\w+)\b[^>]*\saria-hidden="true"[^>]*>/.exec(out);
    if (!m) break;
    if (/^<(br|img|input|hr|path|circle|rect)\b/.test(m[0]) || m[0].endsWith("/>")) {
      out = out.slice(0, m.index) + out.slice(m.index + m[0].length);
      continue;
    }
    const re = new RegExp(`<(/?)${m[1]}\\b[^>]*>`, "g");
    re.lastIndex = m.index;
    let depth = 0;
    let end = out.length;
    for (let t = re.exec(out); t; t = re.exec(out)) {
      depth += t[1] ? -1 : 1;
      if (depth === 0) {
        end = re.lastIndex;
        break;
      }
    }
    out = out.slice(0, m.index) + " " + out.slice(end);
  }
  return out.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
}
/** The orange controls: the kit's primary look, on a control that is on. */
const orange = (html: string) => [...html.matchAll(/<(?:a|button)\b[^>]*class="[^"]*primary[^"]*"[^>]*>/g)].filter((m) => !m[0].includes('aria-disabled="true"')).length;
/** Words about money, a bill, or our MiniMax account: a member's free manga never has them. */
const MONEY = /\$|\bcost\b(?! you nothing)|\bbill\b|usage limit|credits|MiniMax (stopped|did not|was not)|the plan limit/i;

const GEN = createElement("button", { type: "button", className: "primary" }, "Generate manga");
const card = (o: Partial<Parameters<typeof EstimateCard>[0]> = {}) =>
  ({
    book: BOOK, preflight: preflight(), scope: null, limits: { max_pdf_pages: 75, max_source_words: 17500 }, chooser: null, totals: null, toggle: createElement("button", { type: "button" }, "Draw only part of the book"), button: GEN,
    refusal: null, wholeBlocked: false, chooserOpen: false, keepPrivate: createElement("div", { "data-kp": "" }, "Keep private"), free: { ...view(), door: "open" as const }, ...o,
  }) as Parameters<typeof EstimateCard>[0];
const before = (o: Partial<Parameters<typeof EstimateCard>[0]> = {}, role: "owner" | "member" = "member") => draw(createElement(EstimateCard, card(o)), role);

describe("the estimate of a member (row 1, the foot)", () => {
  it("says how many free pages the manga uses, from the server's number, and that they cost nothing", () => {
    const t = said(before());
    expect(t).toContain("Uses up to 6 of your free pages.");
    expect(t).toContain("Free pages cost you nothing.");
    expect(t).toContain("Page 1 in 2 to 6 min once the drawing starts.");
    expect(t).not.toMatch(MONEY);
    expect(t).not.toContain("The whole book is ready in"); // the time is the whole book's, not this short manga's
  });
  it("one left: Uses your last free page.", () => {
    const one = before({ preflight: preflight({ free: start({ pages: 1 }) }), free: { ...view({ state: free({ left: 1, used: 9 }) }), door: "open" } });
    expect(said(one)).toContain("Uses your last free page.");
    // a manga of one page, with more pages left, does not use the last one
    expect(said(before({ preflight: preflight({ free: start({ pages: 1 }) }) }))).toContain("Uses up to 1 of your free pages.");
  });
  it("a book that would get more pages says that this is a short manga of the whole book; one that would not, does not", () => {
    expect(said(before())).toContain("This is a short manga of the whole book.");
    expect(said(before({ preflight: preflight({ estimated_manga_pages: { low: 3, high: 6 } }) }))).not.toContain("short manga");
    // a part of the book is not the whole book
    expect(said(before({ scope: { section_ids: ["s1"] }, chooserOpen: true }))).toContain("This is a short manga of the part you chose.");
  });
  it("with own keys on: what a manga with your own key gets", () => {
    expect(said(before())).not.toContain("your own key");
    expect(said(before({ free: { ...view({ ownKey: true }), door: "open" } }))).toContain("With your own key it gets about 12 to 24 pages.");
  });
  it("keeps the height of the loaded estimate while it loads: the same rows, invisible", () => {
    const html = before({ preflight: undefined, free: { ...view(), door: "wait" } });
    expect(html).toMatch(/aria-hidden="true" data-reserve="estimate"/);
    expect(said(html)).not.toMatch(/Uses|Generate manga/);
  });
  it("no estimate: it does not speak of a cost", () => {
    const t = said(before({ preflight: null }));
    expect(t).not.toMatch(MONEY);
    expect(t).toContain("Free pages cost you nothing.");
  });
});

describe("before Generate, a member", () => {
  it("says what is sent, to whom, and that new manga are public, before the button", () => {
    const html = before();
    const t = said(html);
    expect(t).toContain("The text of the book and pictures of its drawn pages go to MiniMax, an AI service.");
    expect(t).toContain('New manga are public: once the first page is drawn, anyone can find them on this site. "Keep private" changes that.');
    expect(t.indexOf("New manga are public")).toBeLessThan(t.indexOf("Generate manga"));
    expect(html.match(/Generate manga/g)).toHaveLength(1);
    expect(orange(html)).toBe(1);
  });
  it("a private book: the public sentence is not said, and its place stays, so the switch moves nothing", () => {
    const html = before({ book: { ...BOOK, visibility: "private" } });
    expect(said(html)).not.toContain("New manga are public");
    expect(html).toMatch(/aria-hidden="true" data-reserve="public-line"/);
    expect(draw(createElement(BeforeGenerate, { isPublic: true }))).not.toContain("data-reserve");
  });
  it("who pays: Free pages, 6 of 10 left; the link to Settings only with own keys on", () => {
    expect(said(before())).toContain("Draw with Free pages, 6 of 10 left");
    expect(before()).not.toContain("Change in Settings");
    const on = draw(createElement(WhoPays, { state: free(), ownKey: true }));
    expect(said(on)).toBe("Draw with Free pages, 6 of 10 left Change in Settings");
    expect(on).toContain('href="/settings#model"');
    // the number is not known (no answer): no number is made up
    expect(said(draw(createElement(WhoPays, { state: null })))).toBe("Draw with Free pages");
  });
  it("no own key is offered where nobody says that the person may use one", () => {
    expect(FEATURES.ownKey).toBe(true);
    expect(said(before({ free: { ...view(), door: "open" } }))).not.toMatch(/own key/);
    expect(said(draw(createElement(WhoPays, { state: free() })))).not.toContain("Change in Settings");
    expect(wordsOf(block("FREE_PAGES_OUT"), view()).more).toEqual([]);
  });
});

describe("the site owner's page", () => {
  const FREE_WORDS = /free (page|manga)|OUT OF|Draw with|an AI service|New manga are public|In line/i;
  it("has none of the free words, and its estimate is the one it was: labels, cost, not a bill", () => {
    const t = said(before({ free: null, preflight: preflight({ free: null }) }, "owner"));
    expect(t).not.toMatch(FREE_WORDS);
    for (const w of ["Manga pages 12 to 24 pages", "Page 1 is ready in 2 to 6 min", "The whole book is ready in 5 to 58 min", "Cost (estimate) $0.40 to $1.20", "Estimate at MiniMax-M3 rates, not a bill."]) expect(t).toContain(w);
  });
  it("their manga that waits for a slot is drawn as it was: Waiting to start", () => {
    const e = edition("queued", [], { lane: "owner", queue: { ahead: 1, closed: false } });
    expect(bookPageState(BOOK, e, { choosing: false, firstPageJustArrived: false })).toBe("drawing");
    const t = said(panel("drawing", e, { free: null }, "owner"));
    expect(t).toContain("Waiting to start");
    expect(t).not.toMatch(FREE_WORDS);
  });
});

describe("a free manga cannot start: the reason is in the button's place", () => {
  const shut = (b: FreeBlock, over: Partial<FreeView> = {}) => before({ button: GEN, free: { ...view({ block: b, ...over }), door: b } });
  it("one a day", () => {
    const html = shut(block("FREE_RUN_TODAY"));
    const t = said(html);
    expect(t).toContain("You started a free manga today.");
    expect(t).toMatch(new RegExp(`You can start the next one ${BACK}\\.`));
    expect(t).not.toContain("Generate manga");
    expect(t).not.toContain("go to MiniMax"); // nothing is sent: there is nothing to press
    expect(t).not.toContain("Draw only part of the book");
    expect(orange(html)).toBe(0);
  });
  it("another manga of theirs is at work: the server's sentence and the way to the shelf", () => {
    const html = shut(block("ONE_RUN", { message: "You already have a manga being drawn. Wait until it is done, or stop it." }));
    expect(said(html)).toContain("You already have a manga being drawn. Wait until it is done, or stop it. See my shelf");
    expect(html).toMatch(/<a[^>]*href="\/shelf"[^>]*>(?:(?!<\/a>).)*See my shelf/);
    expect(html).not.toContain("Generate manga");
    expect(orange(html)).toBe(0);
  });
  it("the day's budget, for a chosen part: the sentence stands in the chooser, and the choice can change", () => {
    const html = before({ chooserOpen: true, scope: { section_ids: ["s1"] }, chooser: createElement("ul", { "data-chooser": "" }), free: { ...view({ block: block("FREE_DAY_BUDGET") }), door: block("FREE_DAY_BUDGET") } });
    expect(said(html)).toContain(`Free pages are used up for ${DAY}.`);
    expect(html).toContain("data-chooser");
    expect(html).not.toContain("Generate manga");
  });
  it("making was closed while the page was open", () => {
    const t = said(shut(block("CLOSED")));
    expect(t).toContain("Making new manga is closed right now.");
    expect(t).not.toMatch(/free pages|Draw with|Estimate/i); // nothing promises free pages
  });
  it("a refused press is read out; what the page knew when it opened is not", () => {
    expect(shut(block("FREE_RUN_TODAY"), { said: true })).toContain('role="alert"');
    expect(shut(block("FREE_RUN_TODAY"))).not.toContain('role="alert"');
  });
  it("continued too often today: with the server's number, and without one", () => {
    const with5 = said(draw(createElement(FreeReason, { view: view(), block: block("FREE_AGAIN_TODAY", { times: 5 }), drawn: 3 })));
    expect(with5).toContain("You continued a free manga 5 times today.");
    expect(with5).toMatch(new RegExp(`You can continue ${BACK}\\. The pages drawn so far stay\\.`));
    const none = said(draw(createElement(FreeReason, { view: view(), block: block("FREE_AGAIN_TODAY"), drawn: 0 })));
    expect(none).toContain("You can't continue a free manga again today.");
    expect(none).not.toContain("drawn so far");
  });
});

describe("a code that this page does not know: a later server, or an old tab after a deploy", () => {
  const LATER = "FREE_LATER_RULE" as FreeBlock["code"];
  const SERVER = "New free manga start again on Monday.";
  const everywhere = (b: FreeBlock) => {
    const v = view({ block: b });
    const e = edition("cancelled", [A, A, P]);
    return [
      before({ button: GEN, free: { ...v, door: b } }),
      panel("stopped", e, { free: v }),
      panel("partial", edition("completed_with_failures", [A, F]), { free: v }),
      panel("run-failed", edition("failed", [], { error: null, failed_stage: "plan" }), { free: v }),
    ];
  };
  it("shows the server's sentence in the button's place, everywhere", () => {
    for (const html of everywhere(block(LATER, { message: SERVER }))) {
      expect(said(html)).toContain(SERVER);
      expect(said(html)).not.toMatch(/Generate manga|Resume drawing|Retry failed pages|Try again/);
    }
  });
  it("and a general one when the server sent none", () => {
    for (const html of everywhere(block(LATER))) expect(said(html)).toContain("This manga can't be drawn right now.");
  });
  it("a stop with a code of a later server is told as not working, and its stage is read from what there is", () => {
    const e = edition("failed", [A, P], { provider_stop: { code: "FREE_LATER_STOP", at: null, stage: "inking", page: 2, resets_at: null }, failed_stage: "inking" } as unknown as Partial<EditionDetail>);
    expect(said(panel("stopped", e))).toContain("PanelSummary can't draw right now.");
    expect(said(panel("stopped", edition("failed", [A, P], { error: "Something else.", failed_stage: "inking" } as unknown as Partial<EditionDetail>)))).toContain("Resume drawing");
  });
});

describe("OUT OF INK", () => {
  const ink = (b: FreeBlock, over: Partial<FreeView> = {}, more: object = {}) => draw(createElement(OutOfInk, { view: view({ block: b, ...over }), block: b, narrow: false, ...more }));
  it("out of pages: the burst, the sentence and the meter; the way out is a plain link", () => {
    const html = ink(block("FREE_PAGES_OUT"), { state: free({ left: 0, used: 10 }) });
    expect(html).toContain("OUT OF\nINK!");
    expect(html).toMatch(/width:380px;height:230px/);
    expect(said(html)).toContain("You used your 10 free pages.");
    expect(html).toContain('aria-label="0 of 10 free pages left"');
    expect(said(html)).not.toContain("own key");
    expect(said(html)).toContain("See my shelf");
    expect(orange(html)).toBe(0);
  });
  it("with own keys on: Add your own key to keep drawing.", () => {
    expect(said(ink(block("FREE_PAGES_OUT"), { state: free({ left: 0 }), ownKey: true }))).toContain("You used your 10 free pages. Add your own key to keep drawing.");
  });
  it("the numbers are not known: no number is made up, and no meter", () => {
    const html = ink(block("FREE_PAGES_OUT"), { state: null });
    expect(said(html)).toContain("You used all your free pages.");
    expect(html).not.toContain('role="img"');
  });
  it("the day's budget: when they come back, and that the person's own pages are still there", () => {
    const html = ink(block("FREE_DAY_BUDGET"));
    const t = said(html);
    expect(html).toContain("OUT OF\nINK!");
    expect(t).toMatch(new RegExp(`Free pages are used up for ${DAY}\\. They come back ${BACK}\\.`));
    expect(t).toContain(`You still have 6 free pages. We share a daily limit across everyone, and ${SHARED}.`);
    expect(orange(html)).toBe(0);
    expect(said(ink(block("FREE_DAY_BUDGET"), { state: free({ left: 1 }) }))).toContain("You still have 1 free page.");
    expect(said(ink(block("FREE_DAY_BUDGET"), { state: null }))).not.toContain("You still have");
  });
  it("a phone has the smaller burst", () => {
    expect(ink(block("FREE_PAGES_OUT"), {}, { narrow: true })).toMatch(/width:300px;height:180px/);
  });
  it("the page shows it before a book is drawn, with the badge of a book that is not drawn yet", () => {
    expect(bookPageState(BOOK, null, { choosing: false, firstPageJustArrived: false, ink: true })).toBe("ink");
    const hero = draw(createElement(BookHero, { book: BOOK, edition: null, state: "ink", coverSvg: null }));
    expect(said(hero)).toContain("Not drawn yet");
  });
});

function panel(state: RunState, e: EditionDetail, over: Partial<RunPanelProps> = {}, role: "owner" | "member" = "member") {
  const props: RunPanelProps = {
    bookId: BOOK.id, book: BOOK, edition: e, state, now: NOW, stopping: false, pending: null, readHref: `/books/${BOOK.id}/read?edition=${e.id}&page=1`, readLabel: "Start reading", lastRead: null, readHint: null,
    canRead: e.pages.some((p) => p.status === "accepted"), narrow: false, resultPreflight: null, actionError: null, pageConcurrency: 4, onStop: () => {}, onResume: () => {}, onRetry: () => {}, free: view(), ...over,
  };
  return draw(createElement(RunPanel, props), role);
}
const stateOf = (e: EditionDetail) => bookPageState(BOOK, e, { choosing: false, firstPageJustArrived: false }) as RunState;

describe("the line", () => {
  const inLine = (ahead: number, closed = false, pages: PageStatus[] = [], status: EditionStatus = "queued") => edition(status, pages, { queue: { ahead, closed } });
  it.each([
    [3, "In line: 3 books ahead of yours."],
    [1, "In line: 1 book ahead of yours."],
    [0, "In line. Yours is next."],
  ])("%i ahead: %s", (ahead, words) => {
    const e = inLine(ahead);
    expect(stateOf(e)).toBe("queued");
    const html = panel("queued", e);
    expect(said(html)).toContain(`${words} You can close this page. Your place is kept.`);
    expect(said(html)).toContain("Stop drawing");
    expect(said(html)).not.toMatch(/Waiting to start|Running for|Drawing/);
    expect(orange(html)).toBe(0);
    expect(runLiveLine("queued", e, false)).toBe(words);
  });
  it("making is closed: also for a run that was cut by it, whose pages can be read", () => {
    const CLOSED = "Making new manga is closed right now. You can close this page. Your place is kept.";
    expect(said(panel("queued", inLine(2, true)))).toContain(CLOSED);
    const cut = inLine(0, true, [A, A, D, P], "drawing");
    expect(stateOf(cut)).toBe("queued");
    const html = panel("queued", cut);
    expect(said(html)).toContain(CLOSED);
    expect(said(html)).toContain("Read the 2 drawn pages");
    expect(said(html)).not.toMatch(/Drawing page|In line/);
    // the page that was at work when the run was cut waits like the others
    const grid = (state: "queued" | "drawing") => draw(createElement(PagesGrid, { bookId: BOOK.id, edition: cut, state, sectionTitles: {}, canRedraw: false, redrawing: null, onRedraw: () => {} }));
    expect(grid("drawing")).toContain("drawing now");
    expect(grid("queued")).not.toMatch(/drawing now/i);
    expect(orange(html)).toBeLessThanOrEqual(1);
  });
  it("the badge says In line, and a book with drawn pages is not called not drawn", () => {
    const hero = draw(createElement(BookHero, { book: BOOK, edition: inLine(2), state: "queued", coverSvg: null }));
    expect(said(hero)).toContain("In line");
    expect(said(hero)).not.toContain("Drawing now");
    const some = draw(createElement(BookHero, { book: BOOK, edition: inLine(0, false, [A, P]), state: "queued", coverSvg: null }));
    expect(some).not.toContain("Not drawn yet");
  });
  it("Stop was pressed: the button says so; nothing speaks of pages in progress", () => {
    const html = panel("queued", inLine(2), { stopping: true });
    expect(said(html)).toContain("Stopping");
    expect(said(html)).not.toContain("pages in progress");
    expect(runLiveLine("queued", inLine(2), true)).toBe("Stopping");
  });
  it("the lines of the waiting change in one place of fixed height", () => {
    expect(draw(createElement(InLine, { queue: { ahead: 3, closed: false } }))).toMatch(/aria-hidden="true" data-reserve="queue-line"/);
  });
  it("the phone's bar says the same line, and keeps its place", () => {
    const e = inLine(3);
    const b = phoneBar({ narrow: true, state: "queued", hasEdition: true, awaiting: false, active: isActive(e.status), canRead: false });
    expect(b).toEqual({ show: true, kind: "before-page-1", generate: "none" });
    const bar = draw(createElement(RunBar, { kind: "before-page-1", edition: e, state: "queued", readHref: "#", readLabel: "Read", stopping: false, pending: null, onStop: () => {}, free: view() }));
    expect(bar).toContain("In line: 3 books ahead of yours.");
    expect(bar).not.toContain("Page 1 comes first");
  });
  it("a reader of someone else's book never gets the state, and the maker of a book does while making is closed", () => {
    const visitor = (book: BookDetail, e: EditionDetail) => draw(createElement(VisitorBook, { bookId: BOOK.id, book, edition: e, coverSvg: null, lastRead: null, onStop: () => {} }));
    const mine = { ...BOOK, can_make: false };
    const cut = inLine(0, true, [A, D, P], "drawing");
    expect(said(visitor(mine, cut))).toContain("Making new manga is closed right now. You can close this page. Your place is kept.");
    expect(said(visitor(mine, cut))).toContain("Stop drawing");
    expect(said(visitor(mine, cut))).not.toContain("Drawing now");
    const theirs = { ...BOOK, mine: false, can_edit: false, can_make: false };
    const reduced = edition("drawing", [A, D, P], { lane: null, queue: null, reduced: true });
    expect(said(visitor(theirs, reduced))).not.toMatch(/closed right now|Stop drawing/);
  });
});

describe("a free run that stopped in the middle", () => {
  const out = edition("failed", [A, A, A, A, P, P], stop("FREE_PAGES_OUT"));
  const none = free({ left: 0, used: 10 });
  const pagesOut = view({ state: none, block: block("FREE_PAGES_OUT") });
  it("out of pages in a run: which page was the last, what stays and what waits; no burst, the meter, no Resume", () => {
    expect(stateOf(out)).toBe("stopped");
    const html = panel("stopped", out, { free: pagesOut });
    const t = said(html);
    expect(t).toContain("Your free pages ran out after page 4. The 4 pages drawn so far stay. The other 2 wait.");
    expect(html).toContain('aria-label="0 of 10 free pages left"');
    expect(html).not.toContain("OUT OF");
    expect(t).not.toContain("Resume drawing");
    expect(t).toContain("Read the 4 drawn pages");
    expect(orange(html)).toBe(0);
    expect(t).not.toMatch(MONEY);
    expect(runLiveLine("stopped", out, false, pagesOut)).toBe("Your free pages ran out after page 4");
  });
  it("one page drawn, one waiting; and a page that could not be drawn does not wait", () => {
    expect(said(panel("stopped", edition("failed", [A, P], stop("FREE_PAGES_OUT")), { free: pagesOut }))).toContain("ran out after page 1. The page drawn so far stays. The other page waits.");
    const failed = said(panel("stopped", edition("failed", [A, F, A, P, P], stop("FREE_PAGES_OUT")), { free: pagesOut }));
    expect(failed).toContain("ran out after page 3. The 2 pages drawn so far stay. 1 page could not be drawn. The other 2 wait.");
  });
  it("no page was drawn: OUT OF INK, never `after page 0`", () => {
    const html = panel("stopped", edition("failed", [P, P], stop("FREE_PAGES_OUT")), { free: pagesOut });
    expect(html).toContain("OUT OF\nINK!");
    expect(said(html)).toContain("You used your 10 free pages.");
    expect(said(html)).not.toMatch(/after page|drawn so far|Resume/);
  });
  it("the site gives more pages again: Resume is back", () => {
    expect(said(panel("stopped", out, { free: view() }))).toContain("Resume drawing");
  });
  it("the day's budget in a run: OUT OF INK, when they come back, what stays; Resume when the day has ended", () => {
    const e = edition("failed", [A, A, P], stop("FREE_DAY_CAP", RESET));
    const html = panel("stopped", e, { free: view({ block: block("FREE_DAY_BUDGET") }) });
    const t = said(html);
    expect(html).toContain("OUT OF\nINK!");
    expect(t).toMatch(new RegExp(`Free pages are used up for ${DAY}\\. They come back ${BACK}\\.`));
    expect(t).toContain(`You still have 6 free pages. We share a daily limit across everyone, and ${SHARED}.`);
    expect(t).toContain("The 2 pages drawn so far stay.");
    expect(t).not.toContain("Resume drawing");
    const next = panel("stopped", e, { free: view({ now: Date.parse(RESET) + 60_000 }) });
    expect(next).not.toContain("OUT OF");
    expect(said(next)).toContain("Free pages were used up for the day. The 2 pages drawn so far stay.");
    expect(said(next)).toContain("Resume drawing");
    expect(said(next)).not.toMatch(/for today|today's/);
    expect(orange(next)).toBe(1);
  });
  it("the day's budget stopped the run, and the server now gives another reason: the stop is told as past, and the reason is the server's", () => {
    const e = edition("failed", [A, A, P], stop("FREE_DAY_CAP", RESET));
    const html = panel("stopped", e, { free: view({ block: block("FREE_AGAIN_TODAY", { times: 5 }) }) });
    expect(html).not.toContain("OUT OF");
    expect(said(html)).toContain("Free pages were used up for the day. The 2 pages drawn so far stay.");
    expect(said(html)).toContain("You continued a free manga 5 times today.");
    expect(said(html)).not.toMatch(/for today|Resume/);
  });
  it("that the drawn pages stay is said once", () => {
    const again = view({ block: block("FREE_AGAIN_TODAY", { times: 5 }) });
    for (const e of [edition("cancelled", [A, A, P]), edition("failed", [A, A, P], stop("FREE_DAY_CAP", RESET))]) expect(said(panel("stopped", e, { free: again })).match(/drawn so far stay/g)).toHaveLength(1);
  });
  it("making is closed: the closed words are where Resume was", () => {
    const t = said(panel("stopped", edition("cancelled", [A, P]), { free: view({ block: block("CLOSED") }) }));
    expect(t).toContain("Making new manga is closed right now.");
    expect(t).not.toContain("Resume");
  });
  it("there is no Technical detail when the reason says nothing more than the sentence over it", () => {
    const plain = panel("stopped", edition("failed", [A, P], { error: "PanelSummary could not go on with this manga.", failed_stage: "drawing" }));
    expect(said(plain)).toContain("PanelSummary could not go on with this manga.");
    expect(plain).not.toContain("Technical detail");
    expect(panel("stopped", edition("failed", [A, P], { error: null, failed_stage: "drawing" }))).not.toContain("Technical detail");
    // a reason that does say more keeps it
    expect(panel("partial", edition("completed_with_failures", [A, F]))).toContain("Technical detail");
  });
  it("PanelSummary could not draw: no word of MiniMax or of our account; the person may try again", () => {
    const html = panel("stopped", edition("failed", [A, P], stop("FREE_NOT_WORKING")));
    const t = said(html);
    expect(t).toContain("PanelSummary can't draw right now. The page drawn so far stays. Try again later.");
    expect(t).toContain("Resume drawing");
    expect(t).not.toMatch(/MiniMax/);
    expect(said(panel("stopped", edition("failed", [A, A, P], stop("FREE_NOT_WORKING"))))).toContain("PanelSummary can't draw right now. The pages drawn so far stay. Try again later.");
    expect(said(panel("stopped", edition("failed", [], stop("FREE_NOT_WORKING"))))).not.toContain("drawn so far");
  });
  it("a phone has the same sentences, its title too, and the bar has the short one", () => {
    const html = panel("stopped", out, { free: pagesOut, narrow: true });
    expect(said(html)).toContain("Your free pages ran out after page 4.");
    const bar = draw(createElement(RunBar, { kind: "read", edition: out, state: "stopped", readHref: "#", readLabel: "Read the 4 drawn pages", stopping: false, pending: null, onStop: () => {}, free: pagesOut }));
    expect(said(bar)).not.toMatch(/MiniMax/);
    expect(bar).toContain("Your free pages ran out after page 4.");
  });
});

describe("going on with a free manga", () => {
  const partial = edition("completed_with_failures", [A, A, F]);
  const cancelled = edition("cancelled", [A, P, P]);
  it("no page is left: the reason is in Retry's place, and nothing says to press it", () => {
    const html = panel("partial", partial, { free: view({ state: free({ left: 0 }), block: block("FREE_PAGES_OUT") }) });
    const t = said(html);
    expect(t).not.toContain("Retry failed pages");
    expect(t).toContain("You used your 10 free pages.");
    expect(t).toContain("could not be drawn");
    expect(orange(html)).toBe(1); // Start reading
  });
  it("with pages left Retry is there, and says what it uses", () => {
    const t = said(panel("partial", partial));
    expect(t).toContain("Retry failed pages");
    expect(t).toContain("Each page it draws uses one of your free pages.");
  });
  it("stopped by the person, and another manga is at work: no Resume, no word that names it", () => {
    const html = panel("stopped", cancelled, { free: view({ block: block("ONE_RUN", { message: "You already have a manga being drawn. Wait until it is done, or stop it." }) }) });
    const t = said(html);
    expect(t).toContain("Stopped at 1 of 3 pages.");
    expect(t).toContain("You already have a manga being drawn.");
    expect(t).not.toContain("Resume drawing");
  });
  it("Resume promises no more pages than are left", () => {
    expect(said(panel("stopped", edition("cancelled", [A, P, P, P, P])))).toContain("Resume drawing draws the other 4.");
    expect(said(panel("stopped", edition("cancelled", [A, P, P, P, P]), { free: view({ state: free({ left: 2 }) }) }))).toContain("You have 2 free pages left, so Resume drawing draws 2 of the other 4.");
    expect(said(panel("stopped", edition("cancelled", [A, P, P, P, P]), { free: view({ state: null }) }))).toContain("Resume drawing goes on with the other 4.");
  });
  it("a run that failed before a page: a plan of our MiniMax account is never named, and Try again goes when it would be refused", () => {
    const e = edition("failed", [], { error: "plan: insufficient_quota (2056)", failed_stage: "plan" });
    expect(stateOf(e)).toBe("run-failed");
    const html = panel("run-failed", e);
    expect(said(html)).toContain("Try again");
    expect(html).not.toMatch(/insufficient_quota|2056|usage limit|credits/);
    const shut = said(panel("run-failed", e, { free: view({ block: block("FREE_AGAIN_TODAY", { times: 5 }) }) }));
    expect(shut).toContain("You continued a free manga 5 times today.");
    expect(shut).not.toMatch(/Try again/);
  });
  it("a crash before a page was drawn: the server's sentence that the drawn pages stay is left out, and nothing is said twice", () => {
    const crash = "Something went wrong on our side. The pages drawn so far stay. Try again later.";
    const t = said(panel("run-failed", edition("failed", [], { error: crash, failed_stage: "plan" })));
    expect(t).toContain("something went wrong on our side. Try again later.");
    expect(t).toContain("No pages were drawn.");
    expect(t).not.toMatch(/drawn so far|Then press Try again/);
    // with pages it is true, and stays
    expect(said(panel("stopped", edition("failed", [A, A, P], { error: crash, failed_stage: "drawing" })))).toContain("The pages drawn so far stay.");
  });
  it("finished: what it took, and no cost", () => {
    const e = edition("complete", [A, A], { active_seconds: 120, finished_at: "2026-12-22T17:40:00Z" } as Partial<EditionDetail>);
    const t = said(panel("finished", e, { resultPreflight: preflight() }));
    expect(t).toContain("Took 2 min. Free pages cost you nothing.");
    expect(t).not.toMatch(MONEY);
    expect(t).not.toContain("The estimate and the result");
  });
  it("Retry says how far the pages go when fewer are left than are missing", () => {
    const t = said(panel("partial", edition("completed_with_failures", [A, F, F, F]), { free: view({ state: free({ left: 2 }) }) }));
    expect(t).toContain("You have 2 free pages left, so it can draw 2 of the 3.");
  });
  it("no page could be drawn: Retry says what it uses, and nothing about pages that stay", () => {
    const t = said(panel("partial", edition("completed_with_failures", [F, F]), { free: view() }));
    expect(t).toContain("Retry failed pages tries the missing pages again. Each page it draws uses one of your free pages.");
    expect(t).not.toMatch(/The story still reads|pages that are drawn stay/);
  });
  it("the hint of the Pages asks to pick one only when one is drawn, for the site owner and for a member", () => {
    const grid = (state: "partial" | "stopped", statuses: PageStatus[], over: object) => said(draw(createElement(PagesGrid, { bookId: BOOK.id, edition: edition("failed", statuses), state, sectionTitles: {}, canRedraw: false, redrawing: null, onRedraw: () => {}, ...over })));
    for (const state of ["partial", "stopped"] as const)
      for (const over of [{}, { free: view() }]) {
        expect(grid(state, [F, P], over)).toContain("0 of 2 drawn.");
        expect(grid(state, [F, P], over)).not.toContain("Pick one");
        expect(grid(state, [A, P], over)).toContain("1 of 2 drawn. Pick one to start reading there.");
      }
  });
  it("a refused Draw this page again is answered on a finished book too, and read out", () => {
    const e = edition("complete", [A, A]);
    const b = block("FREE_DAY_BUDGET");
    expect(panel("finished", e, { free: view({ block: b, said: true }) })).toMatch(/role="alert"(?:(?!<\/section>)[\s\S])*Free pages are used up for today/);
    expect(said(panel("finished", e, { free: view({ block: b }) }))).not.toContain("used up for today");
  });
  it("Draw this page again says that it uses a page, and gives way to the reason", () => {
    const grid = (over: object) => said(draw(createElement(PagesGrid, { bookId: BOOK.id, edition: edition("complete", [A, A]), state: "finished", sectionTitles: {}, canRedraw: true, redrawing: null, onRedraw: () => {}, defaultBeats: true, ...over })));
    expect(grid({ free: view() })).toContain("Uses 1 of your free pages.");
    expect(grid({ free: view() })).not.toContain("$");
    const shut = grid({ free: view({ state: free({ left: 0 }), block: block("FREE_PAGES_OUT") }) });
    expect(shut).not.toContain("Draw this page again");
    expect(shut).toContain("You used your 10 free pages.");
    expect(grid({})).toContain("About $0.02 (estimate)");
  });
  it("Continue with the next section: its place has the reason", () => {
    const parts = { parts: [], remaining: [{ id: "s2", title: "Two", page_start: 3, page_end: 4, word_count: 300 }], can_continue: true, continue_from: "e1" } as unknown as BookParts;
    const next = (over: object) => draw(createElement(ContinueNext, { bookId: BOOK.id, parts, pending: false, refusal: null, narrow: false, onContinue: () => {}, ...over }));
    const open = next({ free: view() });
    expect(said(open)).toContain("Continue with “Two”");
    expect(open).not.toContain("$");
    const shut = next({ free: { ...view(), refused: { kind: "generate", scopeKey: "null", at: NOW, block: block("FREE_RUN_TODAY") } } });
    expect(said(shut)).toContain("You started a free manga today.");
    expect(said(shut)).not.toContain("Continue with “Two”");
  });
  it("Continue is off until its first answer is here, and the card says what it waits for, in the place of the estimate", () => {
    const parts = { parts: [], remaining: [{ id: "s2", title: "Two", page_start: 3, page_end: 4, word_count: 300 }], can_continue: true, continue_from: "e1" } as unknown as BookParts;
    const next = (over: object, role: "owner" | "member") => draw(createElement(ContinueNext, { bookId: BOOK.id, parts, pending: false, refusal: null, narrow: false, onContinue: () => {}, ...over }), role);
    const html = next({ free: view() }, "member");
    expect(said(html)).toContain("Checking your free pages.");
    expect(html).toMatch(/aria-hidden="true" data-reserve="continue-estimate"/);
    const id = /id="([^"]+)"[^>]*>Checking your free pages\./.exec(html)?.[1];
    expect(html).toMatch(new RegExp(`<button[^>]*aria-describedby="${id}"`));
    expect(html).toMatch(/<button[^>]*aria-disabled="true"/);
    // the site owner's card is as it was
    expect(next({ free: null }, "owner")).not.toContain("Checking");
  });
  it("the plan review: the pages it uses in place of money; Draw the pages gives way to the reason", () => {
    const e = edition("awaiting_plan_review", [P, P, P], { draw_estimate_usd: { low: 0.1, high: 0.3 }, book: { logline: null, cast: [], claims: [] } } as unknown as Partial<EditionDetail>);
    const review = (over: object) => draw(createElement(PlanReview, { book: BOOK, edition: e, pending: null, actionError: null, narrow: false, onApprove: () => {}, onStop: () => {}, free: view(), ...over }));
    const t = said(review({}));
    expect(t).toContain("Uses up to 3 of your free pages.");
    expect(t).toContain("Draw the pages");
    expect(t).not.toMatch(MONEY);
    const shut = review({ free: view({ block: block("FREE_PAGES_OUT"), state: free({ left: 0 }) }) });
    expect(said(shut)).not.toContain("Draw the pages");
    expect(said(shut)).not.toContain("then draw the pages");
    expect(said(shut)).toContain("You used your 10 free pages.");
    expect(orange(shut)).toBe(0);
  });
  it("the phone's bar keeps its box: the short sentence is where the paid button was", () => {
    const e = edition("awaiting_plan_review", [P, P, P]);
    const shut = view({ block: block("FREE_PAGES_OUT"), state: free({ left: 0 }) });
    const bar = (kind: "review" | "generate", over: object) =>
      draw(createElement(PhoneBarContent, { kind, book: BOOK, edition: e, choice: WHOLE_BOOK, limits: null, generateButton: GEN, pending: null, onApprove: () => {}, runState: null, readHref: "#", readLabel: "", stopping: false, onStop: () => {}, ...over }));
    expect(bar("review", { free: view() })).toContain("Draw the pages");
    expect(bar("review", { free: shut })).not.toContain("Draw the pages");
    expect(bar("review", { free: shut })).toContain("You used your 10 free pages.");
    expect(bar("generate", { generateButton: createElement(BarReason, { size: "lg", children: "You started a free manga today." }) })).toContain("You started a free manga today.");
  });
});
