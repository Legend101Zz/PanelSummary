import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookDetail, EditionDetail, MeUser } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";
import { addressed, elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { ShareButton, type ShareButtonProps } from "@/components/share/ShareButton";
import { Fin } from "./FinView";
import { Reader, type SharedView } from "./Reader";

// Share in the reader: whose manga has the button, what it shares, and that it moves nothing.
const B = "0123456789abcdef01234567";
const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown, held: null as Promise<void> | null, query: "", undrawn: [] as number[], asked: 0 }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(server.query), usePathname: () => window.location.pathname }));
vi.mock("@/lib/features", async (original) => ({ FEATURES: { ...(await original<typeof import("@/lib/features")>()).FEATURES, share: true } }));
vi.mock("@/lib/hooks", async (original) => ({ ...(await original<typeof import("@/lib/hooks")>()), usePoll: () => undefined }));
vi.mock("@/lib/api", async (original) => {
  const reads = {
    whose: async () => ({ book_id: B, card: "c4rd" }),
    getBook: async () => {
      server.asked++;
      await server.held;
      return server.book;
    },
    listEditions: async () => [{ id: "e1", pages_accepted: 3 }],
    getEdition: async () => server.edition,
    loadPage: async (_: string, n: number) => ({ page_number: n, status: server.undrawn.includes(n) ? "failed" : "accepted", svg: server.undrawn.includes(n) ? null : "<svg/>", panels: [], error: null }),
  };
  return { ...(await original<typeof import("@/lib/api")>()), ...reads, withLink: () => reads };
});

const book = (over: Partial<BookDetail> = {}) => ({ id: B, title: "Four Tales", author: "A. Writer", mine: false, visibility: "public", owner_handle: "writer", feed_edition_id: "e1", saved: false, can_make: false, sections: [], ...over }) as unknown as BookDetail;
const edition = (not: number[] = []) => ({ id: "e1", book_id: B, status: not.length ? "completed_with_failures" : "complete", page_total: 3, pages: [1, 2, 3].map((n) => ({ page_number: n, status: not.includes(n) ? "failed" : "accepted" })) }) as unknown as EditionDetail;
const GUEST: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: true, refresh: async () => {} };
const MEMBER: MeState = { ...GUEST, user: { id: "u1", role: "member" } as MeUser };
const SHARED: SharedView = { page: 1, book: { title: "Four Tales", maker: "writer" }, signedIn: false };

beforeEach(() => {
  Object.assign(FEATURES, { share: true });
  Object.assign(server, { book: book(), edition: edition(), held: null, query: "edition=e1&page=2", undrawn: [], asked: 0 });
  const page = emptyPage({ window: addressed(`/books/${B}/read?edition=e1&page=2`) });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("HTMLElement", class {});
  return () => vi.unstubAllGlobals();
});

function open(shared?: SharedView, person = GUEST) {
  const s = stage(Reader, { bookId: B, shared }, [[MeContext, person]]);
  /** The button in the bar; `seen: false`: it holds its place only. */
  const bar = () => {
    const share = s.all(ShareButton)[0] as unknown as ReactElement<ShareButtonProps> | undefined;
    return share && { ...share.props, seen: !/unseen/.test(String(share.props.className)) };
  };
  return {
    ...s,
    bar,
    next: async () => {
      (s.all("button").find((b) => b.props["aria-label"] === "Next page")!.props.onClick as () => void)();
      await s.settle();
    },
    fin: () => {
      const share = s.props(Fin)?.share;
      return share ? (elementsWith(share, "book")[0].props as unknown as ShareButtonProps) : null;
    },
  };
}

describe("Share in the reader", () => {
  it("has the manga and the page that is on the screen", async () => {
    const s = open();
    await s.settle();
    expect(s.bar()).toMatchObject({ seen: true, page: 2, part: "e1", book: { id: B, title: "Four Tales", author: "A. Writer", owner_handle: "writer", visibility: "public" } });
    await s.next();
    expect(s.bar()).toMatchObject({ page: 3, part: "e1" });
  });

  it("names the part that is open, whichever the feed has, and its page with it", async () => {
    for (const feed_edition_id of ["e2", null, undefined]) {
      server.book = book({ feed_edition_id });
      const s = open();
      await s.settle();
      expect(s.bar(), String(feed_edition_id)).toMatchObject({ seen: true, page: 2, part: "e1" });
    }
  });

  it("at FIN, on a page that is not drawn, and in a part whose first page is not drawn (no link opens that one yet), it is the whole manga alone", async () => {
    const end = open();
    await end.settle();
    await end.next();
    await end.next();
    expect(end.props(Fin)).toBeTruthy();
    expect([end.bar()!.seen, end.bar()!.page]).toEqual([true, undefined]);

    Object.assign(server, { edition: edition([2]), undrawn: [2] });
    const gap = open();
    await gap.settle();
    expect([gap.bar()!.seen, gap.bar()!.page]).toEqual([true, undefined]);

    Object.assign(server, { edition: edition([1]), undrawn: [1] });
    const other = open();
    await other.settle();
    expect(other.bar()).toMatchObject({ seen: true, page: undefined });
  });

  it("of a newer part whose first page is not drawn, being drawn, stopped or finished, it names the part that others see: a link that was sent stays what it was", async () => {
    server.query = "edition=e2&page=3";
    for (const status of ["drawing", "cancelled", "completed_with_failures"]) {
      Object.assign(server, { book: book({ mine: true }), edition: { ...edition([1]), id: "e2", status }, undrawn: [1] });
      const s = open(undefined, MEMBER);
      await s.settle();
      expect(s.bar(), status).toMatchObject({ seen: true, page: undefined, part: "e1" });
      await s.next();
      // only a finished part has a FIN
      if (status === "completed_with_failures") expect(s.fin()).toMatchObject({ part: "e1" });
      else expect(s.fin(), status).toBeNull();
      server.book = book({ mine: true, feed_edition_id: null });
      const none = open(undefined, MEMBER);
      await none.settle();
      expect(none.bar()!.part, status).toBeNull();
    }
    Object.assign(server, { book: book({ mine: true }), edition: { ...edition([2]), id: "e2", status: "drawing" }, undrawn: [2] });
    const drawn = open(undefined, MEMBER);
    await drawn.settle();
    expect(drawn.bar()).toMatchObject({ page: 3, part: "e2" });
  });

  it("before the part that is open is here, nobody knows of its first page: the link names the one that others see", async () => {
    Object.assign(server, { edition: new Promise(() => {}), query: "edition=e2&page=2" });
    const s = open();
    await s.settle();
    expect(s.bar()).toMatchObject({ seen: true, page: undefined, part: "e1" });
  });

  it("holds its place before the book is known, and where there is nothing to share", async () => {
    let come = () => {};
    server.held = new Promise((r) => (come = r));
    const s = open();
    await s.settle();
    expect(s.bar()!.seen).toBe(false);
    come();
    await s.settle();
    expect(s.bar()!.seen).toBe(true);
    for (const over of [{ visibility: "private" }, { mine: true, hidden: true }, { mine: true, undrawn: true }] as Partial<BookDetail>[]) {
      server.book = book(over);
      const none = open(undefined, MEMBER);
      await none.settle();
      expect(none.bar()!.seen, JSON.stringify(over)).toBe(false);
    }
  });

  it("on a shared page it is there from the start: the link that opened it is good", async () => {
    server.held = new Promise(() => {});
    const s = open(SHARED);
    await s.settle();
    expect(s.bar()).toMatchObject({ seen: true, page: undefined, book: { id: B, title: "Four Tales", visibility: "public" } });
  });

  it("whoever reads with a secret link has none, and no place for one either; nor has the maker at that address", async () => {
    for (const mine of [false, true]) {
      server.book = book({ mine, visibility: "private" });
      const s = open({ ...SHARED, link: LINK }, mine ? MEMBER : GUEST);
      await s.settle();
      expect(s.bar()).toBeUndefined();
      expect(s.fin()).toBeNull();
    }
  });

  it("FIN of one's own manga has it too; somebody else's has it in the bar alone", async () => {
    for (const mine of [true, false]) {
      server.book = book({ mine });
      server.query = "edition=e1&page=3";
      const s = open(undefined, MEMBER);
      await s.settle();
      await s.next();
      expect(s.props(Fin)).toBeTruthy();
      if (mine) expect(s.fin()).toMatchObject({ book: { id: B }, part: "e1" });
      else expect(s.fin()).toBeNull();
      expect(s.fin()?.page).toBeUndefined();
    }
  });

  it("what the menu made or found is looked up", async () => {
    server.book = book({ mine: true, visibility: "private" });
    const s = open(undefined, MEMBER);
    await s.settle();
    const before = server.asked;
    server.book = book({ mine: true, visibility: "public" });
    s.bar()!.onChange!();
    await s.settle();
    expect([server.asked, s.bar()!.book.visibility]).toEqual([before + 1, "public"]);
  });

  it("has both titles as soon as the book is known; before that the one that the server told a stranger", async () => {
    let come = () => {};
    server.held = new Promise((r) => (come = r));
    server.book = book({ mine: true, can_edit: true, title: "divorce papers final", title_for_others: "Untitled book" });
    const s = open({ ...SHARED, book: { title: "Untitled book", maker: "writer" } }, MEMBER);
    await s.settle();
    expect(s.bar()!.book).toMatchObject({ title: "Untitled book", mine: false });
    expect(s.bar()!.book.can_edit).toBeFalsy();
    come();
    await s.settle();
    expect(s.bar()!.book).toMatchObject({ title: "divorce papers final", title_for_others: "Untitled book", can_edit: true });
  });

  it("a manga that nobody has answered for yet is nobody's own", async () => {
    server.held = new Promise(() => {});
    const s = open(SHARED);
    await s.settle();
    expect(s.bar()!.book.mine).toBe(false);
  });

  it("is not there while sharing is off", async () => {
    Object.assign(FEATURES, { share: false });
    server.book = book({ mine: true });
    server.query = "edition=e1&page=3";
    const s = open(undefined, MEMBER);
    await s.settle();
    await s.next();
    expect([s.bar(), s.fin()]).toEqual([undefined, null]);
  });
});
