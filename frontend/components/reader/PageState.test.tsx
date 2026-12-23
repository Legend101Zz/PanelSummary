import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EditionDetail, EditionPage } from "@/lib/api";
import { START_NOTE_ID } from "@/components/book/startCheck";
import { PAID_AGAIN, START_LOADING, START_UNSURE } from "@/lib/words";
import type { FreeView } from "@/components/book/FreePages";
import { waysOn } from "@/components/book/goOn";
import type { KeyHere } from "@/components/relay/RelayProvider";
import type { FreeBlock } from "@/components/book/freeLogic";
import { PageState, wrongBook } from "./Reader";

function edition(status: string): EditionDetail {
  return { id: "8bd807c518ebcbba9dc61bee", book_id: "1299c0bd0f84fc7722eeb820", status, page_total: 4, pages: [], provider_stop: null } as unknown as EditionDetail;
}

function page(status: "failed" | "pending"): EditionPage {
  return { page_number: 2, status, error: status === "failed" ? { message: "x" } : null } as unknown as EditionPage;
}

const render = (canMake: boolean, ed: EditionDetail, pg: EditionPage, retry: { retrying?: boolean; held?: boolean; note?: string | null; refusal?: string | null } = {}) =>
  renderToStaticMarkup(
    createElement(PageState, {
      canMake,
      bookId: "1299c0bd0f84fc7722eeb820",
      pageNumber: 2,
      total: 4,
      edition: ed,
      page: pg,
      missing: false,
      retrying: retry.retrying ?? false,
      retryHeld: retry.held ?? false,
      retryNote: retry.note ?? null,
      retryError: retry.refusal ?? null,
      onRetry: () => undefined,
    }),
  );

describe("PageState: drawing costs money, so Retry and Resume are the maker's only", () => {
  it("a failed page: the maker has Retry failed pages and could not be drawn", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"));
    expect(html).toContain("This page could not be drawn");
    expect(html).toContain("Retry failed pages");
  });

  it("a failed page: a visitor (guest or member) reads the same page and has no button", () => {
    const html = render(false, edition("completed_with_failures"), page("failed"));
    expect(html).toContain("This page could not be drawn");
    expect(html).not.toContain("Retry failed pages");
    expect(html).not.toContain("<button");
  });

  it("an undrawn page of a stopped edition: the maker has Resume drawing, a visitor has none", () => {
    const ed = edition("cancelled");
    expect(render(true, ed, page("pending"))).toContain("Resume drawing");
    const visitor = render(false, ed, page("pending"));
    expect(visitor).toContain("Drawing stopped before this page.");
    expect(visitor).not.toContain("Resume drawing");
    expect(visitor).not.toContain("<button");
  });
});

describe("PageState: a visitor's failed page says only what is true for a visitor (final review m-5)", () => {
  const failedPage = (message: string) => ({ page_number: 2, status: "failed", error: { message } }) as unknown as EditionPage;
  const many = (status: string): EditionDetail =>
    ({ ...edition(status), pages: [{ page_number: 2, status: "failed" }, { page_number: 3, status: "failed" }] }) as unknown as EditionDetail;

  it("shows the title, the count line and Back to the book, and nothing else", () => {
    for (const status of ["drawing", "completed_with_failures"]) {
      const html = render(false, many(status), failedPage("The page did not pass its checks."));
      expect(html).toContain("This page could not be drawn");
      expect(html).toContain("2 pages in this book could not be drawn.");
      expect(html).toContain("Back to the book");
      expect(html).not.toContain("No reason was recorded");
      expect(html).not.toContain("You can retry this page");
      expect(html).not.toContain("Drawing is starting again");
      expect(html).not.toContain("Technical detail");
      expect(html).not.toContain("The page did not pass its checks.");
    }
  });
  it("the maker still reads the reason and the way on", () => {
    const html = render(true, many("drawing"), failedPage("The page did not pass its checks."));
    expect(html).toContain("You can retry this page when it finishes.");
  });
});

describe("PageState: a manga on the person's own key", () => {
  const yes = { can_start: true, code: null, message: null, resets_at: null };
  const SAVED: KeyHere = { saved: true, tested_at: "2026-12-20T10:00:00Z" };
  const NONE: KeyHere = { saved: false, tested_at: null };
  const FREE = { state: { limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: "2026-12-23T00:00:00Z" }, block: null, now: 0, said: false } as unknown as FreeView;
  const own = (over: object = {}): EditionDetail =>
    ({ ...edition("failed"), lane: "own_key", go_on: yes, go_on_lanes: ["own_key"], provider_stop: { code: "OWN_KEY_AWAY", at: "2026-12-22T17:30:00Z" }, pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "pending" }], ...over }) as unknown as EditionDetail;
  const show = (ed: EditionDetail, o: { key?: KeyHere; pg?: EditionPage; canMake?: boolean; free?: FreeView | null; blocked?: boolean } = {}) =>
    renderToStaticMarkup(
      createElement(PageState, {
        canMake: o.canMake ?? true, bookId: "b1", pageNumber: 2, total: 4, edition: ed, page: o.pg ?? page("pending"), missing: false, retrying: false, retryHeld: false, retryNote: null, retryError: null, onRetry: () => undefined,
        free: o.free === undefined ? FREE : o.free, ways: waysOn({ lanes: ed.go_on_lanes, lane: ed.lane, stop: ed.provider_stop ?? null, goOn: ed.go_on, key: o.key ?? SAVED, refused: null, oursBlocked: !!o.free?.block }),
      }),
    ).replace(/&#x27;/g, "'");

  it("paused: the book page's words and Keep drawing, and nothing about free pages", () => {
    const html = show(own());
    expect(html).toContain("Paused while you were away.");
    expect(html).toContain("1 of 4 pages are drawn.");
    expect(html).toMatch(/<button[^>]*>Keep drawing<\/button>/);
    expect(html).not.toMatch(/free page|Resume drawing/i);
  });
  it("no key here, or a wrong one: the way to Settings, and no button that would be refused", () => {
    const none = show(own(), { key: NONE });
    expect(none).toContain("There is no key in this browser.");
    expect(none).toMatch(/<a class="btn" href="\/settings#model">Add my key<\/a>/);
    const wrong = show(own({ provider_stop: { code: "OWN_KEY_WRONG", at: "2026-12-22T17:30:00Z" } }));
    expect(wrong).toContain("MiniMax said your key is wrong.");
    expect(wrong).toMatch(/href="\/settings#model">Check my key/);
    for (const html of [none, wrong]) expect(html).not.toContain("<button");
  });
  it("a page that failed: the button says whose money it spends, and who sends the bill", () => {
    const html = show(own({ status: "completed_with_failures", provider_stop: null }), { pg: page("failed") });
    expect(html).toContain("Retry with my key");
    expect(html).not.toContain("Retry failed pages");
    expect(html).toContain("Your provider bills you for each page it draws.");
    expect(html).not.toMatch(/free page|Technical detail/i);
  });
  it("a free manga whose person has no page left, and a tested key: the reason, and the key", () => {
    const out = { ...FREE, block: { code: "FREE_PAGES_OUT", message: null, resetsAt: null, times: null } } as unknown as FreeView;
    const html = show(own({ lane: "free", go_on_lanes: ["free", "own_key"], provider_stop: { code: "FREE_PAGES_OUT" } }), { free: out });
    expect(html).toContain("Keep drawing with my key");
    expect(html).not.toContain("Resume drawing");
  });
  it("a reader of somebody else's manga learns nothing about its key", () => {
    const html = show(own({ go_on: null, go_on_lanes: null, provider_stop: null }), { canMake: false, free: null, key: NONE });
    expect(html).toContain("Drawing stopped before this page.");
    expect(html).not.toMatch(/key|MiniMax|Paused/);
  });
});

describe("wrongBook: an edition of another book is not here (final review m-8)", () => {
  it("is true only when the edition names another book", () => {
    expect(wrongBook({ book_id: "b2" } as EditionDetail, "b1")).toBe(true);
    expect(wrongBook({ book_id: "b1" } as EditionDetail, "b1")).toBe(false);
  });
});

describe("PageState: Retry says nothing false about a paid run", () => {
  const failed = () => render(true, edition("completed_with_failures"), page("failed"), { held: true, note: START_UNSURE });

  it("while the reader does not know, Retry failed pages is off, and the words say why (the button points at them)", () => {
    const html = failed();
    expect(html).toContain("Retry failed pages");
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain(`id="${START_NOTE_ID}"`);
    expect(html).toContain(START_UNSURE);
    expect(html).toContain(`aria-describedby="${START_NOTE_ID}"`);
    expect(html).toContain("This page could not be drawn");
  });

  it("with no note and nothing held, Retry is on and there is no note", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"));
    expect(html).not.toMatch(/<button[^>]*disabled/);
    expect(html).not.toContain(START_NOTE_ID);
    expect(html).not.toContain("Could not start again");
  });

  it("a refusal can take the focus: the button it was pressed on is gone, or was off meanwhile", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"), { refusal: "This edition has no failed pages." });
    expect(html).toMatch(/<[a-z]+ (?=[^>]*role="alert")(?=[^>]*tabindex="-1")[^>]*>(?:<p[^>]*>)?This edition has no failed pages\./);
  });

  it("a refusal shows the server's sentence as given, as an alert, and never the old 'Could not start again. <raw error>'", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"), { refusal: "Drawing could not be resumed. This edition has no failed pages. Try again in a moment." });
    expect(html).toContain("This edition has no failed pages.");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Could not start again");
  });

  it("Resume drawing is held the same way", () => {
    const html = render(true, edition("cancelled"), page("pending"), { held: true, note: START_LOADING });
    expect(html).toContain("Resume drawing");
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain(START_LOADING);
  });

  it("a visitor gets no button and no note, even if a check were somehow held", () => {
    const html = render(false, edition("completed_with_failures"), page("failed"), { held: true, note: START_UNSURE });
    expect(html).not.toContain("<button");
    expect(html).not.toContain(START_UNSURE);
  });
});

describe("PageState: Retry and Resume take the book page's 400 ms guard, with the reader's own look", () => {
  it("Retry failed pages is the reader's own button (same classes), marked data-paid=\"wait\" until it has been still for 400 ms, and no line yet", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"));
    expect(html).toMatch(/<button type="button" class="btn btn-redpen"[^>]*data-paid="wait"[^>]*>Retry failed pages<\/button>/);
    expect(html.match(/<button /g)?.length).toBe(1);
    expect(html).not.toContain(PAID_AGAIN.retry);
  });

  it("Resume drawing too: the reader's own classes, data-paid=\"wait\", no line yet", () => {
    const html = render(true, edition("cancelled"), page("pending"));
    expect(html).toMatch(/<button type="button" class="btn"[^>]*data-paid="wait"[^>]*>Resume drawing<\/button>/);
    expect(html).not.toContain(PAID_AGAIN.resume);
  });

  it("held, it is still off and still points at the note", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"), { held: true, note: START_UNSURE });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="start-note"|<button[^>]*aria-describedby="start-note"[^>]*disabled=""/);
  });
});

describe("PageState: a member's free manga has the book page's words", () => {
  const RESET = "2026-12-23T00:00:00Z";
  const NOW = Date.parse("2026-12-22T18:00:00Z");
  const block = (code: FreeBlock["code"], over: Partial<FreeBlock> = {}): FreeBlock => ({ code, message: null, resetsAt: code === "FREE_PAGES_OUT" || code === "ONE_RUN" || code === "CLOSED" ? null : RESET, times: null, ...over });
  const view = (over: Partial<FreeView> = {}): FreeView => ({ state: { limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: RESET }, block: null, now: NOW, said: false, ...over });
  const stopped = (code: string | null, over: Partial<EditionDetail> = {}): EditionDetail =>
    ({
      ...edition(code ? "failed" : "cancelled"), lane: "free", queue: null, page_total: 10,
      pages: Array.from({ length: 10 }, (_, i) => ({ page_number: i + 1, section_id: "s1", status: i < 4 ? "accepted" : "pending", attempts: 1, beat: "", error: null })),
      provider_stop: code ? { code, at: null, stage: "drawing", page: 5, resets_at: null } : null, ...over,
    }) as unknown as EditionDetail;
  const draw = (ed: EditionDetail, pg: EditionPage | null, free: FreeView | null, over: { mine?: boolean; canMake?: boolean } = {}) =>
    renderToStaticMarkup(
      createElement(PageState, { canMake: true, bookId: "b", pageNumber: 5, total: ed.page_total, edition: ed, page: pg, missing: pg === null, retrying: false, retryHeld: false, retryNote: null, retryError: null, onRetry: () => undefined, free, ...over }),
    ).replace(/&#x27;/g, "'");
  const undrawn = { page_number: 5, status: "pending", error: null } as unknown as EditionPage;

  it("why it stopped, what stays, and Resume drawing while it may go on", () => {
    const ran = draw(stopped("FREE_PAGES_OUT"), undrawn, view());
    expect(ran).toContain("Your free pages ran out after page 4.");
    expect(ran).toContain("The 4 pages drawn so far stay.");
    expect(ran).toContain("Resume drawing");
    const day = draw(stopped("FREE_DAY_CAP"), undrawn, view());
    expect(day).toContain("Free pages were used up for the day.");
    const off = draw(stopped("FREE_NOT_WORKING"), undrawn, view());
    expect(off).toContain("PanelSummary can't draw right now.");
    expect(off).toContain("Try again later.");
    for (const html of [ran, day, off]) expect(html).not.toMatch(/MiniMax|Technical detail|\bkey\b/);
  });
  it("no Resume drawing while the server would refuse it: the reason is in its place, once", () => {
    const out = draw(stopped("FREE_PAGES_OUT"), undrawn, view({ block: block("FREE_PAGES_OUT"), state: { limit: 10, used: 10, left: 0, goes_on_left: 5, resets_at: RESET } }));
    expect(out).toContain("Your free pages ran out after page 4.");
    expect(out).not.toContain("<button");
    const again = draw(stopped(null), undrawn, view({ block: block("FREE_AGAIN_TODAY", { times: 5 }) }));
    expect(again).toContain("Drawing stopped before this page.");
    expect(again).toMatch(/You continued a free manga 5 times today\.<?/);
    expect(again).toMatch(/You can continue (today|tomorrow) at /);
    expect(again).not.toContain("<button");
    const closed = draw(stopped(null), undrawn, view({ block: block("CLOSED") }));
    expect(closed).toContain("Making new manga is closed right now.");
    expect(closed).not.toContain("<button");
  });
  it("the day's shared pages are used up: that, and when they come back, once", () => {
    const out = draw(stopped("FREE_DAY_CAP"), undrawn, view({ block: block("FREE_DAY_BUDGET") }));
    expect(out).toMatch(/Free pages are used up for today\. They come back (today|tomorrow) at /);
    expect(out.match(/used up for today/g)).toHaveLength(1);
    expect(out).toContain("The 4 pages drawn so far stay.");
    expect(out).not.toContain("<button");
  });
  it("a refusal of the press just now is read out", () => {
    expect(draw(stopped(null), undrawn, view({ block: block("ONE_RUN", { message: "You already have a manga being drawn." }), said: true }))).toMatch(/role="alert"[^>]*>(?:(?!<\/div>)[\s\S])*You already have a manga being drawn\./);
  });
  it("a page that could not be drawn: a plain reason, what a retry uses, and no Retry while it would be refused", () => {
    const bad = { page_number: 5, status: "failed", error: { message: "MiniMax usage limit reached (2056)" } } as unknown as EditionPage;
    const ed = stopped(null, { status: "completed_with_failures", pages: [{ page_number: 5, status: "failed" }] as unknown as EditionDetail["pages"] });
    const html = draw(ed, bad, view());
    expect(html).toContain("could not be drawn");
    expect(html).not.toMatch(/MiniMax|2056|usage limit/);
    expect(html).toContain("Each page it draws uses one of your free pages.");
    expect(html).toContain("Retry failed pages");
    const no = draw(ed, bad, view({ block: block("FREE_PAGES_OUT") }));
    expect(no).toContain("You used your 10 free pages.");
    expect(no).not.toContain("Retry failed pages");
  });
  it("a member does not read the engine's own text about a failed page; the site owner does", () => {
    const bad = { page_number: 5, status: "failed", error: { message: "panel 3 overlaps panel 4 by 12 units" } } as unknown as EditionPage;
    const ed = stopped(null, { status: "completed_with_failures", pages: [{ page_number: 5, status: "failed" }] as unknown as EditionDetail["pages"] });
    const member = draw(ed, bad, view());
    expect(member).toContain("This page could not be drawn");
    expect(member).not.toMatch(/Technical detail|overlaps/);
    // without it the reason would only say the title again
    expect(member.match(/This page could not be drawn/g)).toHaveLength(1);
    expect(draw(ed, bad, null)).toContain("Technical detail: panel 3 overlaps panel 4 by 12 units");
  });
  it("in line: the page waits and says where the manga stands, never that it is being drawn", () => {
    const line = stopped(null, { status: "queued", queue: { ahead: 2, closed: false } });
    const html = draw(line, { ...undrawn, status: "drawing" } as EditionPage, view());
    expect(html).toContain("Page 5 is waiting to be drawn");
    expect(html).toContain("In line: 2 books ahead of yours.");
    expect(html).not.toContain("is being drawn");
    const none = draw({ ...line, page_total: 0, pages: [] }, null, view());
    expect(none).toContain("In line: 2 books ahead of yours.");
    expect(none).not.toContain("still being planned");
    expect(draw(line, undrawn, null, { mine: false, canMake: false })).toContain("In line: 2 books ahead of it.");
  });
  it("the site owner's own page is as it was", () => {
    const ed = stopped("PROVIDER_LIMIT", { lane: "owner" } as Partial<EditionDetail>);
    expect(draw(ed, undrawn, null)).toContain("Nothing was sent for this page.");
    expect(draw(ed, undrawn, null)).not.toContain("free page");
  });
});
