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
import { RunPanel, type RunPanelProps } from "./RunPanel";
import { VisitorBook, type VisitorBookProps } from "./VisitorBook";

// Share on the book page, and what the words beside Keep private say of a secret link.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown, asked: 0 }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "b1" }), useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/features", async (original) => ({ FEATURES: { ...(await original<typeof import("@/lib/features")>()).FEATURES, share: true } }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => (server.asked++, server.book),
  listEditions: async () => [server.edition],
  getEdition: async () => server.edition,
  getBookParts: async () => null,
  getPreflight: async () => null,
  getStatus: async () => null,
  getMe: async () => ({ free: null }),
  loadPage: async () => ({ status: "pending" }),
}));

const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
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
  server.asked = 0;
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

describe("Share on the book page", () => {
  it.each([
    ["finished", edition("complete", ["accepted", "accepted"])],
    ["with pages missing", edition("completed_with_failures", ["accepted", "failed"])],
    ["stopped", edition("cancelled", ["accepted", "pending"])],
  ])("one's own manga, %s: the whole of it, also a private one", async (_, e) => {
    for (const visibility of ["public", "private"] as const) {
      const s = await open(book({ visibility }), e);
      expect(s.share(), visibility).toMatchObject({ book: { id: "b1", visibility, feed_edition_id: "e1" } });
      expect(s.share()!.page).toBeUndefined();
    }
  });

  it("the paid button of a manga with pages missing never has it at its side, where it would take its place", async () => {
    const s = await open(book(), edition("completed_with_failures", ["accepted", "failed"]));
    const html = renderToStaticMarkup(createElement(MeContext.Provider, { value: me("member") }, createElement(RunPanel, s.props(RunPanel) as RunPanelProps)));
    const row = (at: string) => html.lastIndexOf('<div class="', html.indexOf(at));
    expect(html.indexOf("Retry failed pages")).toBeGreaterThan(-1);
    expect(html.indexOf('aria-label="Share"')).toBeGreaterThan(html.lastIndexOf("Retry failed pages"));
    expect(row('aria-label="Share"')).toBeGreaterThan(html.indexOf("Retry failed pages"));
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
    expect((await open(book(theirs), edition("complete", ["accepted"]), null)).share()).toMatchObject({ book: { id: "b1" } });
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
    const s = await open(book({ link: LINK }), edition("complete", ["accepted"]));
    const keep = () => ((s.props(RunPanel) as RunPanelProps).keepPrivate as ReactElement<KeepPrivateProps>).props;
    expect(keep().book.link).toBe(LINK);
    server.book = new Promise(() => {}); // the next look has not come yet
    keep().onChanged!("private");
    s.draw();
    expect([keep().book.visibility, keep().book.link]).toEqual(["private", null]);
  });
});

describe("the words beside Keep private, when there is a secret link", () => {
  const html = (over: Partial<KeepPrivateProps["book"]>, role: "owner" | "member" = "member") =>
    renderToStaticMarkup(createElement(MeContext.Provider, { value: me(role) }, createElement(KeepPrivate, { book: { id: "b1", visibility: "public", mine: true, ...over } })));
  const line = (over: Partial<KeepPrivateProps["book"]>, role?: "owner" | "member") => html(over, role).match(/<p [^>]*>([\s\S]*?)<\/p>/)![1].replace(/<svg[\s\S]*?<\/svg>/, "");

  it("private: who can read it, with the people who have the link", () => {
    expect(line({ visibility: "private", link: LINK })).toBe("Private, only you, the site owner and people with the link can read it");
    expect(line({ visibility: "private", link: LINK }, "owner")).toBe("Private, only you and people with the link can read it.");
    expect(line({ visibility: "private", link: null })).toBe(KEEP_PRIVATE.on);
  });

  it("public again, with a link from before: the switch ends it, and that is said before the press", () => {
    expect(line({ link: LINK })).toBe("Public, anyone can read it. Keep private also ends its secret link.");
    expect(line({ link: null })).toBe(KEEP_PRIVATE.off);
  });

  it("the switch was pressed and the page does not know it yet: the link is not promised any more", () => {
    const s = stage(KeepPrivate, { book: { id: "b1", visibility: "public", mine: true, link: LINK } } as KeepPrivateProps, [[MeContext, me("member")]]);
    const shown = () => (s.tree() as ReactElement<{ visibility: string; onLine: string; onChoose: (v: string) => void }>).props;
    shown().onChoose("private");
    s.draw();
    expect([shown().visibility, shown().onLine]).toEqual(["private", KEEP_PRIVATE.on]);
  });

  it("the link itself is in none of it, and its lines have their room before there is one", () => {
    expect(html({ visibility: "private", link: LINK })).not.toContain(LINK);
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
      expect(html({ mine: false, visibility, link: LINK })).toBe(theirs);
    }
    Object.assign(FEATURES, { share: false });
    expect(html({})).not.toContain("link");
  });
});
