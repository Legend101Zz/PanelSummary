import type { ReactElement } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookDetail, EditionDetail, EditionPageSummary, MeUser, PageStatus } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import BookPage from "@/app/(app)/books/[id]/page";
import { ShareButton, type ShareButtonProps } from "@/components/share/ShareButton";
import { KEEP_PRIVATE } from "@/lib/words";
import { KeepPrivate, type KeepPrivateProps } from "./KeepPrivate";
import { ContinueNext } from "./Parts";
import { RunPanel, type RunPanelProps } from "./RunPanel";
import { VisitorBook, type VisitorBookProps } from "./VisitorBook";

// Share on the book page, and what the words beside Keep private say of a secret link.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown, parts: null as unknown, asked: 0 }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "b1" }), useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/features", async (original) => ({ FEATURES: { ...(await original<typeof import("@/lib/features")>()).FEATURES, share: true } }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => (server.asked++, server.book),
  listEditions: async () => [server.edition],
  getEdition: async () => server.edition,
  getBookParts: async () => server.parts,
  continueEdition: async () => ({ edition: server.edition }),
  getPreflight: async () => null,
  getStatus: async () => null,
  getMe: async () => ({ free: null }),
  loadPage: async () => ({ status: "pending" }),
}));

const book = (over: Partial<BookDetail> = {}) =>
  ({ id: "b1", title: "Two Tales", author: "", status: "parsed", page_count: 9, word_count: 900, section_count: 1, sections: [], owner_handle: "writer", visibility: "public", feed_edition_id: "e1", mine: true, can_edit: true, can_make: true, can_see_source: true, ...over }) as unknown as BookDetail;
const edition = (status: string, pages: PageStatus[]) =>
  ({
    id: "e1", book_id: "b1", status, lane: "free", page_total: pages.length, pages_accepted: pages.filter((p) => p === "accepted").length, pages_failed: 0, provider_stop: null, coverage: {}, policy: {}, error: null, job: null, job_id: null, has_plan: true,
    totals: { calls: 0, failed_calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0, model_ms: 0 },
    created_at: "2026-12-18T00:00:00Z", finished_at: "2026-12-18T00:10:00Z",
    pages: pages.map((p, i) => ({ page_number: i + 1, section_id: "s1", status: p, attempts: 1, beat: "", error: null }) as EditionPageSummary),
  }) as unknown as EditionDetail;
const me = (role: "owner" | "member" | null): MeState => ({ status: "ready", user: role ? ({ id: "u1", role } as MeUser) : null, signup: "open", google: true, canMake: true, making: "open", canDelete: false, refresh: async () => {} });

beforeEach(() => {
  Object.assign(FEATURES, { share: true });
  Object.assign(server, { parts: null, asked: 0 });
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  return () => vi.unstubAllGlobals();
});

/** The book page, and what its panel (the maker's, or everybody's) draws. */
async function open(b: BookDetail, e: EditionDetail, role: "owner" | "member" | null = "member") {
  Object.assign(server, { book: b, edition: e });
  const s = stage(BookPage, {}, [[MeContext, me(role)]]);
  await s.settle();
  const panel = () => (s.props(RunPanel) ? stage(RunPanel, s.props(RunPanel) as RunPanelProps, [[MeContext, me(role)]]) : stage(VisitorBook, s.props(VisitorBook) as VisitorBookProps, [[MeContext, me(role)]]));
  const share = () => (panel().all(ShareButton)[0] as unknown as ReactElement<ShareButtonProps> | undefined)?.props;
  return { ...s, panel, share };
}

const keepOf = (s: Awaited<ReturnType<typeof open>>) => ((s.props(RunPanel) as RunPanelProps).keepPrivate as ReactElement<KeepPrivateProps>).props;

describe("Share on the book page", () => {
  it.each([
    ["finished", edition("complete", ["accepted", "accepted"])],
    ["with pages missing", edition("completed_with_failures", ["accepted", "failed"])],
    ["stopped", edition("cancelled", ["accepted", "pending"])],
  ])("one's own manga, %s: the whole of it, also a private one", async (_, e) => {
    for (const visibility of ["public", "private"] as const) {
      const s = await open(book({ visibility }), e);
      expect(s.share(), visibility).toMatchObject({ part: "e1", book: { id: "b1", visibility } });
      expect(s.share()!.page).toBeUndefined();
    }
  });

  describe("a newest part without its first page: the link names the part that others see, and stays with it", () => {
    const newest = (status: string, pages: PageStatus[]) => ({ ...edition(status, pages), id: "e2" });
    const theirs = { mine: false, can_edit: false, can_make: false, can_see_source: false };

    it.each([
      ["stopped before any page", newest("cancelled", ["pending", "pending"])],
      ["stopped with a later page", newest("cancelled", ["pending", "accepted"])],
      ["finished, the first page missing", newest("completed_with_failures", ["failed", "accepted"])],
      ["its first page is drawn once more", newest("complete", ["drawing", "accepted"])],
    ])("the maker, %s", async (_, e) => {
      for (const visibility of ["public", "private"] as const) expect((await open(book({ visibility }), e)).share()!.part, visibility).toBe("e1");
      expect((await open(book({ feed_edition_id: null }), e)).share()!.part).toBeNull();
    });

    it("a visitor, stopped with a later page", async () => {
      expect((await open(book(theirs), newest("cancelled", ["pending", "accepted"]), null)).share()!.part).toBe("e1");
    });

    it("while it is being drawn the page has no Share before that page is there, and then it names this part", async () => {
      for (const [over, role] of [[{}, "member"], [theirs, null]] as const) {
        expect((await open(book(over), newest("drawing", ["drawing", "accepted"]), role)).share()).toBeUndefined();
      }
      expect((await open(book(theirs), newest("drawing", ["accepted", "drawing"]), null)).share()!.part).toBe("e2");
      expect((await open(book(), newest("cancelled", ["accepted", "pending"]))).share()!.part).toBe("e2");
    });

    it("the page was open since before the part that others see now: the link names that one all the same", async () => {
      for (const before of [{ feed_edition_id: null, undrawn: true }, { feed_edition_id: "e0" }]) {
        server.parts = { can_continue: true, continue_from: "e1", remaining: [{ id: "s2", title: "Two", word_count: 100, page_start: 1, page_end: 2 }], parts: [] };
        const s = await open(book(before), edition("complete", ["accepted"]));
        expect(s.share()!.part).toBe("e1");
        server.edition = newest("cancelled", ["pending"]);
        s.props(ContinueNext)!.onContinue("e1", ["s2"]);
        await s.settle();
        expect((s.props(RunPanel) as RunPanelProps).edition.id).toBe("e2");
        expect(s.share()?.part, JSON.stringify(before)).toBe("e1");
      }
    });
  });

  it("the paid button of a manga with pages missing never has it at its side, where it would take its place", async () => {
    const s = await open(book(), edition("completed_with_failures", ["accepted", "failed"]));
    const html = renderToStaticMarkup(createElement(MeContext.Provider, { value: me("member") }, createElement(RunPanel, s.props(RunPanel) as RunPanelProps)));
    const row = (at: string) => html.lastIndexOf('<div class="', html.indexOf(at));
    expect(html.indexOf("Retry failed pages")).toBeGreaterThan(-1);
    expect(html.indexOf('aria-label="Share"')).toBeGreaterThan(html.lastIndexOf("Retry failed pages"));
    expect(row('aria-label="Share"')).toBeGreaterThan(html.indexOf("Retry failed pages"));
  });

  it("has both titles: the maker's and the one that others read", async () => {
    const s = await open(book({ title: "divorce papers final", title_for_others: "Untitled book" }), edition("complete", ["accepted"]));
    expect(s.share()!.book).toMatchObject({ title: "divorce papers final", title_for_others: "Untitled book", can_edit: true });
  });

  it("what the menu made or found is looked up", async () => {
    const s = await open(book({ visibility: "private" }), edition("complete", ["accepted"]));
    const before = server.asked;
    s.share()!.onChange!();
    await s.settle();
    expect(server.asked).toBe(before + 1);
  });

  it("somebody else's manga that can be read", async () => {
    const theirs = { mine: false, can_edit: false, can_make: false, can_see_source: false };
    expect((await open(book(theirs), edition("complete", ["accepted"]), null)).share()).toMatchObject({ part: "e1", book: { id: "b1" } });
    expect((await open(book(theirs), edition("drawing", ["accepted", "drawing"]), null)).share()).toBeTruthy();
    expect((await open(book({ ...theirs, undrawn: true }), edition("drawing", ["drawing"]), null)).share()).toBeUndefined();
  });

  it("not before the first page is drawn, and from then on without a new look at the book", async () => {
    expect((await open(book({ undrawn: true }), edition("completed_with_failures", ["failed", "accepted"]))).share()).toBeUndefined();
    expect((await open(book({ undrawn: true }), edition("complete", ["accepted", "accepted"]))).share()).toBeTruthy();
  });

  it("not on a manga that was hidden, not for the site owner on a member's private one, and not while sharing is off", async () => {
    const e = edition("complete", ["accepted"]);
    expect((await open(book({ hidden: true, visibility: "private" }), e)).share()).toBeUndefined();
    expect((await open(book({ mine: false, can_make: false, visibility: "private" }), e, "owner")).share()).toBeUndefined();
    Object.assign(FEATURES, { share: false });
    expect((await open(book(), e)).share()).toBeUndefined();
  });

  it("the site owner makes a member's manga private: Share is gone, and its place stays, or the switch would move from under the finger", () => {
    const theirs = book({ mine: false });
    const props: VisitorBookProps = { bookId: "b1", book: theirs, edition: edition("complete", ["accepted"]), coverSvg: null, lastRead: null };
    const s = stage(VisitorBook, props, [[MeContext, me("owner")]]);
    const share = () => s.all(ShareButton).map((e) => (e.props as unknown as ShareButtonProps).className ?? "shown");
    expect(share()).toEqual(["shown"]);
    s.again({ ...props, book: { ...theirs, visibility: "private" } });
    expect(share()).toEqual([expect.stringContaining("unseen")]);
    s.again(props);
    expect(share()).toEqual(["shown"]);
  });

  it("a manga that is switched to private has lost its link", async () => {
    const s = await open(book({ hasLink: true }), edition("complete", ["accepted"]));
    expect(keepOf(s).book.hasLink).toBe(true);
    server.book = new Promise(() => {}); // the next look has not come yet
    keepOf(s).onChanged!("private");
    s.draw();
    expect([keepOf(s).book.visibility, keepOf(s).book.hasLink]).toEqual(["private", false]);
  });

  it("Keep private is on its way: Share knows it, before the server has answered and before the page has looked again", async () => {
    const s = await open(book(), edition("complete", ["accepted"]));
    server.book = new Promise(() => {});
    keepOf(s).onTurning!("private");
    s.draw();
    expect(s.share()!.book).toMatchObject({ visibility: "public", turning: "private" });
    keepOf(s).onChanged!("private");
    keepOf(s).onTurning!(undefined);
    s.draw();
    expect([s.share()!.book.visibility, s.share()!.book.turning]).toEqual(["private", undefined]);
  });

  it("an older look that is answered last does not bring the link back", async () => {
    const s = await open(book({ visibility: "private", hasLink: true }), edition("complete", ["accepted"]));
    let come = (_: unknown) => {};
    server.book = new Promise((r) => (come = r));
    s.share()!.onChange!(); // asked before the link was turned off
    server.book = book({ visibility: "private", hasLink: false });
    s.share()!.onChange!(); // and after
    await s.settle();
    expect(keepOf(s).book.hasLink).toBe(false);
    come(book({ visibility: "private", hasLink: true }));
    await s.settle();
    expect(keepOf(s).book.hasLink).toBe(false);
  });

  it("nor does one from before the switch, whenever it comes", async () => {
    const s = await open(book({ hasLink: true }), edition("complete", ["accepted"]));
    let come = (_: unknown) => {};
    server.book = new Promise((r) => (come = r));
    s.share()!.onChange!();
    server.book = new Promise(() => {}); // the look after the switch takes its time
    keepOf(s).onChanged!("private");
    come(book({ hasLink: true }));
    await s.settle();
    expect([keepOf(s).book.visibility, keepOf(s).book.hasLink]).toEqual(["private", false]);
  });
});

describe("the words beside Keep private, when there is a secret link", () => {
  const html = (over: Partial<KeepPrivateProps["book"]>, role: "owner" | "member" = "member") =>
    renderToStaticMarkup(createElement(MeContext.Provider, { value: me(role) }, createElement(KeepPrivate, { book: { id: "b1", visibility: "public", mine: true, ...over } })));
  const line = (over: Partial<KeepPrivateProps["book"]>, role?: "owner" | "member") => html(over, role).match(/<p [^>]*>([\s\S]*?)<\/p>/)![1].replace(/<svg[\s\S]*?<\/svg>/, "");

  it("private: who can read it, with the people who have the link", () => {
    expect(line({ visibility: "private", hasLink: true })).toBe("Private, only you, the site owner and people with the link can read it");
    expect(line({ visibility: "private", hasLink: true }, "owner")).toBe("Private, only you and people with the link can read it.");
    expect(line({ visibility: "private", hasLink: false })).toBe(KEEP_PRIVATE.on);
  });

  it("while nobody has said whether there is one, no word about who can read it", () => {
    for (const role of ["member", "owner"] as const) expect(line({ visibility: "private", hasLink: undefined }, role)).toBe("Private. It does not show in the feed.");
    expect(line({ hasLink: undefined })).toBe(KEEP_PRIVATE.off);
    Object.assign(FEATURES, { share: false }); // a link from before still opens the manga
    expect(line({ visibility: "private", hasLink: undefined })).toBe("Private. It does not show in the feed.");
    expect(line({ visibility: "private", hasLink: true })).toBe(KEEP_PRIVATE.onLink);
  });

  it("the look after the menu made one fails: nothing is said that may not be true any more", async () => {
    const s = await open(book({ visibility: "private", hasLink: false }), edition("complete", ["accepted"]));
    server.book = Promise.reject(new Error("no line"));
    s.share()!.onChange!();
    await s.settle();
    expect(keepOf(s).book.hasLink).toBeUndefined();
    server.book = book({ visibility: "private", hasLink: true });
    s.share()!.onChange!();
    await s.settle();
    expect(keepOf(s).book.hasLink).toBe(true);
  });

  it("public again, with a link from before: the switch ends it, and that is said before the press", () => {
    expect(line({ hasLink: true })).toBe("Public, anyone can read it. Keep private also ends its secret link.");
    expect(line({ hasLink: false })).toBe(KEEP_PRIVATE.off);
  });

  it("the switch was pressed and the page does not know it yet: the link is not promised any more", () => {
    const s = stage(KeepPrivate, { book: { id: "b1", visibility: "public", mine: true, hasLink: true } } as KeepPrivateProps, [[MeContext, me("member")]]);
    const shown = () => (s.tree() as ReactElement<{ visibility: string; onLine: string; onChoose: (v: string) => void }>).props;
    shown().onChoose("private");
    s.draw();
    expect([shown().visibility, shown().onLine]).toEqual(["private", KEEP_PRIVATE.on]);
  });

  it("its lines have their room before there is one", () => {
    for (const visibility of ["public", "private"] as const) {
      const room = [...html({ visibility }).matchAll(/data-reserve="keep-private-line"[^>]*>([\s\S]*?)<\/span>/g)].map((m) => m[1]).join("|");
      expect(room).toContain("people with the link can read it");
      expect(room).toContain("also ends its secret link");
    }
    // the site owner on a member's manga: none of the maker's lines, and the same words with a link and without one
    for (const visibility of ["public", "private"] as const) {
      const theirs = html({ mine: false, visibility });
      expect(theirs).not.toContain("people with the link can read it");
      expect(theirs).not.toContain("also ends its secret link");
      expect(html({ mine: false, visibility, hasLink: true })).toBe(theirs);
    }
    Object.assign(FEATURES, { share: false });
    expect(html({})).not.toContain("link");
  });
});
