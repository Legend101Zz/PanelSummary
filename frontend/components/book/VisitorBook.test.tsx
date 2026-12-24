import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, EditionDetail, EditionPageSummary, EditionStatus, PageStatus } from "@/lib/api";
import { madeByLine } from "@/lib/words";
import { KeepPrivate } from "./KeepPrivate";
import { RemoveBook } from "./RemoveBook";
import { About } from "./ContentsAbout";
import { RunPanel, type RunPanelProps } from "./RunPanel";
import { VisitorBook, visitorState } from "./VisitorBook";

const BOOK: BookDetail = {
  id: "1299c0bd0f84fc7722eeb820",
  title: "The Happy Prince and Other Tales",
  author: "Oscar Wilde",
  status: "parsed",
  error: null,
  page_count: 68,
  word_count: 16159,
  section_count: 2,
  parser: "pymupdf",
  parse_job_id: null,
  created_at: "2026-12-18T00:00:00Z",
  owner_handle: "sample_owner",
  visibility: "public",
  mine: false,
  can_edit: false,
  can_make: false,
  can_see_source: false,
  sections: [
    { id: "s1", title: "The Happy Prince", page_start: 3, page_end: 12, word_count: 3000 },
    { id: "s2", title: "The Nightingale and the Rose", page_start: 13, page_end: 24, word_count: 3500 },
  ],
};

/** An edition as a reader gets it: reduced, no policy, no spend, no error, no stop reason. */
function edition(status: EditionStatus, statuses: PageStatus[], over: Partial<EditionDetail> = {}): EditionDetail {
  const pages: EditionPageSummary[] = statuses.map((s, i) => ({ page_number: i + 1, section_id: i < 2 ? "s1" : "s2", status: s, attempts: 1, beat: "A beat that is the plan's.", error: null }));
  return {
    id: "8bd807c518ebcbba9dc61bee",
    book_id: BOOK.id,
    status,
    page_total: statuses.length,
    pages_accepted: statuses.filter((s) => s === "accepted").length,
    pages_failed: statuses.filter((s) => s === "failed").length,
    coverage: {},
    totals: { calls: 0, failed_calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0, model_ms: 0 },
    policy: {},
    error: null,
    provider_stop: null,
    job_id: null,
    created_at: "2026-12-18T00:00:00Z",
    finished_at: null,
    job: null,
    pages,
    has_plan: statuses.length > 0,
    reduced: true,
    ...over,
  } as unknown as EditionDetail;
}

const A = "accepted" as const;
const F = "failed" as const;
const D = "drawing" as const;
const P = "pending" as const;

const render = (e: EditionDetail | null, over: Partial<Parameters<typeof VisitorBook>[0]> = {}, book: BookDetail = BOOK) =>
  renderToStaticMarkup(createElement(VisitorBook, { bookId: book.id, book, edition: e, coverSvg: null, lastRead: null, parts: null, ...over }));
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

// Everything a person who did not make the book might be shown, in every state of the book.
const STATES: [string, EditionDetail | null][] = [
  ["no edition yet", null],
  ["drawing", edition("drawing", [A, A, D, P])],
  ["planning (the plan waits for its maker)", edition("awaiting_plan_review", [])],
  ["stopped by a provider", edition("failed", [A, A, F, P], { error: null, provider_stop: null })],
  ["cancelled", edition("cancelled", [A, P, P, P])],
  ["failed before any page", edition("failed", [])],
  ["finished with a page missing", edition("completed_with_failures", [A, A, A, F])],
  ["finished", edition("complete", [A, A, A, A])],
];

describe("VisitorBook", () => {
  it("the kicker says who wrote the book and who made it", () => {
    const html = unescape(render(edition("complete", [A, A])));
    expect(html.replace(/<[^>]*>/g, "")).toContain("Book by Oscar Wilde · made by @sample_owner");
    expect(html).not.toContain("made by you");
  });

  it("the maker, who sees this page while making is closed, reads that it was made by them", () => {
    const html = unescape(render(edition("complete", [A, A]), {}, { ...BOOK, mine: true, can_edit: true })).replace(/<[^>]*>/g, "");
    expect(html).toContain("Book by Oscar Wilde · made by you");
    expect(html).not.toContain("made by @");
  });

  it("has the title, the pages and the contents, and the read button once a page can be read", () => {
    const html = unescape(render(edition("complete", [A, A, A, A])));
    expect(html).toContain("The Happy Prince and Other Tales</h1>");
    expect(html).toContain('id="pages-title"');
    expect(html).toContain('id="contents-title"');
    expect(html).toMatch(/<a[^>]*href="\/books\/1299c0bd0f84fc7722eeb820\/read\?edition=8bd807c518ebcbba9dc61bee&page=1"[^>]*>(?:(?!<\/a>).)*Start reading/);
  });

  it("the read button continues from this browser's saved place", () => {
    const html = unescape(render(edition("complete", [A, A, A, A]), { lastRead: 3 }));
    expect(html).toContain("Continue from page 3");
    expect(html).toContain("page=3");
  });

  it("no read button while nothing can be read", () => {
    for (const e of [null, edition("awaiting_plan_review", []), edition("failed", []), edition("drawing", [P, P])]) expect(render(e)).not.toContain("Start reading");
  });

  it("has no paid button, no estimate, no cost, no Keep private, no page beats switch", () => {
    for (const [name, e] of STATES) {
      const html = unescape(render(e));
      expect(html, name).not.toMatch(/Generate manga|Draw the pages|Draw this page again|Resume drawing|Retry failed pages|Stop drawing|Start drawing|Draw only part/);
      expect(html, name).not.toMatch(/estimate|Estimate|\$\d|cost|Cost|tokens/);
      expect(html, name).not.toContain("Keep private");
      expect(html, name).not.toContain("Show page beats");
      expect(html, name).not.toContain('role="switch"');
      expect(html, name).not.toMatch(/<button(?![^>]* aria-label="Share")/);
    }
  });

  it("says nothing about a provider, a key, a plan, a stop reason or a PDF page, in any state", () => {
    for (const [name, e] of STATES) {
      const html = unescape(render(e));
      expect(html, name).not.toMatch(/MiniMax|provider|Provider|API key|\bkey\b|plan ran out|stopped with an error|Drawing stopped|You stopped|MAX_SUBMITS/);
      expect(html, name).not.toMatch(/PDF page|PDF viewer|\/source/);
    }
  });

  it("a reader who may not see the source gets no link to it, and the contents keep the manga pages", () => {
    const e = edition("complete", [A, A, A, A]);
    const html = unescape(render(e));
    expect(html).not.toContain("/source");
    expect(html).toContain("The Happy Prince");
    expect(html).toContain("manga pages");
  });

  it("a reader who may see the source (the public sample) gets the PDF page links back", () => {
    const html = unescape(render(edition("complete", [A, A, A, A]), {}, { ...BOOK, can_see_source: true }));
    expect(html).toContain("/source?page=3");
  });

  it("an owner who may edit but not make gets Keep private, and nothing else changes", () => {
    const owner = { ...BOOK, mine: true, can_edit: true };
    const withKeep = unescape(render(edition("complete", [A, A]), { keepPrivate: createElement(KeepPrivate, { book: owner }) }, owner));
    expect(withKeep).toContain("Keep private");
    expect(withKeep).not.toMatch(/Generate manga|Retry failed pages|Show page beats/);
  });

  it("a page that failed shows as a page that could not be drawn, with no reason", () => {
    const html = unescape(render(edition("completed_with_failures", [A, F])));
    expect(html).toContain("could not be drawn");
    expect(html).not.toMatch(/MAX_SUBMITS|rejected/);
  });
});

describe("visitorState: only what a reader may know", () => {
  it("a book still being read says so; a run that waits for its maker, or failed before any page, looks like a book not drawn yet", () => {
    expect(visitorState({ status: "parsing" }, null)).toBe("reading");
    expect(visitorState({ status: "parsed" }, null)).toBe("before");
    expect(visitorState({ status: "parsed" }, edition("awaiting_plan_review", []))).toBe("before");
    expect(visitorState({ status: "parsed" }, edition("failed", []))).toBe("before");
  });
  it("drawing, stopped, partial and finished keep their words", () => {
    expect(visitorState({ status: "parsed" }, edition("drawing", [A, P]))).toBe("drawing");
    expect(visitorState({ status: "parsed" }, edition("cancelled", [A, P]))).toBe("stopped");
    expect(visitorState({ status: "parsed" }, edition("completed_with_failures", [A, F]))).toBe("partial");
    expect(visitorState({ status: "parsed" }, edition("complete", [A, A]))).toBe("finished");
  });
});

describe("the site owner on a member's book", () => {
  const THEIRS: BookDetail = { ...BOOK, mine: false, can_edit: true, can_make: false, can_see_source: true };
  const waits = (over: Partial<EditionDetail> = {}, pages: PageStatus[] = []) => edition("queued", pages, { lane: "free", queue: { ahead: 2, closed: false }, reduced: false, ...over } as Partial<EditionDetail>);
  /** Every button but Share, which bookShare.test.tsx looks at. */
  const buttons = (html: string) => [...html.matchAll(/<button(?![^>]* aria-label="Share")[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());

  it("a manga that waits says so, in words about the book and not about 'yours', with Stop drawing and nothing else to press", () => {
    const html = unescape(render(waits(), { onStop: () => undefined }, THEIRS));
    expect(html).toContain('data-state="queued"');
    expect(html).toContain("In line: 2 books ahead of it.");
    expect(html).toContain("Its place is kept.");
    expect(html).not.toMatch(/of yours|Yours is|Your place/);
    expect(html).not.toMatch(/being drawn/i);
    expect(buttons(html)).toEqual(["Stop drawing"]);
  });
  it("also while making is closed", () => {
    const html = unescape(render(waits({ queue: { ahead: 0, closed: true } }), { onStop: () => undefined }, THEIRS));
    expect(html).toContain("Making new manga is closed right now.");
    expect(buttons(html)).toEqual(["Stop drawing"]);
  });
  it("a manga being drawn has Stop drawing too, over the read button; pressed, it says Stopping, and a failure is said", () => {
    const drawing = edition("drawing", [A, D, P], { lane: "free", reduced: false } as Partial<EditionDetail>);
    const html = render(drawing, { onStop: () => undefined }, THEIRS);
    expect(html).toContain('data-state="drawing"');
    expect(buttons(html)).toEqual(["Stop drawing"]);
    expect(html.indexOf("Stop drawing")).toBeLessThan(html.indexOf("/read?edition="));
    const stopping = render(drawing, { onStop: () => undefined, stopping: true }, THEIRS);
    expect(buttons(stopping)).toEqual(["Stopping"]);
    expect(stopping).toMatch(/<button[^>]*disabled/);
    expect(render(drawing, { onStop: () => undefined, stopError: "The drawing could not be stopped." }, THEIRS)).toMatch(/role="alert"[\s\S]*The drawing could not be stopped\./);
  });
  it("a manga at rest, or one that waits for its maker's approval, has nothing to stop", () => {
    for (const e of [null, edition("complete", [A, A]), edition("cancelled", [A, P]), edition("failed", [A, F]), edition("awaiting_plan_review", [])]) expect(render(e, { onStop: () => undefined }, THEIRS)).not.toContain("Stop drawing");
  });
  it("a reader who may not edit the book is not told that it waits: it is not drawn yet, and has no Stop", () => {
    const html = render(waits({ queue: null, lane: null, reduced: true }));
    expect(html).toContain('data-state="before"');
    expect(html).toContain("Not drawn yet");
    expect(html).not.toMatch(/Stop drawing|Drawing now|In line/);
    const others = { status: "parsed", mine: false, can_edit: false } as const;
    expect(visitorState(others, waits({}, [P, P]))).toBe("before");
    // one that has pages already, and waits to go on, or was cut in the middle
    expect(visitorState(others, waits({}, [A, P]))).toBe("drawing");
    expect(visitorState(others, waits({ status: "drawing" }, [P, P]))).toBe("drawing");
  });
});

describe("the reduced views of an edition, when a screen is handed one", () => {
  it("the run summary has no cost line: not 'About $0', not 'The cost was not recorded'", () => {
    const e = edition("complete", [A, A], { finished_at: "2026-12-18T00:12:00Z" });
    const props: RunPanelProps = {
      bookId: BOOK.id,
      book: BOOK,
      edition: e,
      state: "finished",
      now: Date.parse("2026-12-18T00:20:00Z"),
      stopping: false,
      pending: null,
      readHref: "#",
      readLabel: "Start reading",
      lastRead: null,
      readHint: null,
      canRead: true,
      narrow: false,
      resultPreflight: null,
      actionError: null,
      pageConcurrency: 4,
      onStop: () => {},
      onResume: () => {},
      onRetry: () => {},
    };
    const html = renderToStaticMarkup(createElement(RunPanel, props));
    expect(html).not.toMatch(/\$|cost|Cost|not a bill/);
    // the maker's own edition (not reduced, nothing recorded) still says so
    const own = renderToStaticMarkup(createElement(RunPanel, { ...props, edition: { ...e, reduced: false } }));
    expect(own).toContain("The cost was not recorded.");
  });

  it("About this adaptation names no provider, no model and no token count when the edition is reduced", () => {
    const e = edition("complete", [A, A], { policy: { page_model: "a-model" }, totals: { input_tokens: 9000, output_tokens: 1000, cost_usd: 0.4 } as never });
    const html = renderToStaticMarkup(createElement(About, { edition: e }));
    expect(html).not.toMatch(/MiniMax|a-model|tokens|9,000|10,000|\$/);
    expect(html).toContain("The PanelSummary renderer drew each page as SVG.");
    const own = renderToStaticMarkup(createElement(About, { edition: { ...e, reduced: false } }));
    expect(own).toContain("MiniMax");
    expect(own).toContain("a-model");
  });
});

describe("madeByLine", () => {
  it("is the author and the maker, either alone, or nothing", () => {
    expect(madeByLine("Oscar Wilde", "sample_owner")).toBe("Book by Oscar Wilde · made by @sample_owner");
    expect(madeByLine("  Oscar Wilde ", null)).toBe("Book by Oscar Wilde");
    expect(madeByLine("", "sample_owner")).toBe("Made by @sample_owner");
    expect(madeByLine(undefined, null)).toBe("");
  });
});

describe("removing the book, for a person who has it but cannot make manga", () => {
  it("is the last control of their page", () => {
    const mine = { ...BOOK, mine: true, can_edit: true, can_remove: true };
    const removeBook = createElement(RemoveBook, { book: mine });
    const html = render(edition("complete", [A, A]), { removeBook }, mine);
    const last = html.match(/<(a|button)\b[^>]*>(?:(?!<\/\1>).)*<\/\1>/g)?.at(-1) ?? "";
    expect(last).toContain("Remove this book…");
  });
});

describe("a book that could not be read, on a reader's page", () => {
  const failed = { ...BOOK, status: "failed" as const, page_count: 0, sections: [] };
  const page = (error: string | null) => unescape(render(null, {}, { ...failed, error }));
  it("says so in one sentence when no reason is told (a guest, another member)", () => {
    expect(page(null)).toContain(">This PDF could not be read.</p>");
  });
  it("shows the server's reason to a person who is told it (the site owner on a member's book)", () => {
    const h = page("This PDF is locked with a password. Upload one without a password.");
    expect(h).toContain(">This PDF is locked with a password. Upload one without a password.</p>");
    expect(h).not.toContain("could not be read.");
    expect(h).not.toContain("OCR");
  });
  it("says nothing of it on a book that was read", () => {
    expect(render(null)).not.toContain("could not be read.");
  });
});
