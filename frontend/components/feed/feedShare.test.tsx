import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedItem } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";
import { addressed, emptyPage, stage } from "@/lib/testing/stage";
import { ShareButton, type ShareButtonProps } from "@/components/share/ShareButton";
import { FeedCard } from "./FeedCard";
import { FeedScreen } from "./FeedScreen";

// Share on the cards of the feed.
const server = vi.hoisted(() => ({ items: [] as unknown[], asked: 0 }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("") }));
vi.mock("@/lib/features", async (original) => ({ FEATURES: { ...(await original<typeof import("@/lib/features")>()).FEATURES, share: true } }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getFeed: async () => ({ items: server.items, next_cursor: null, has_newer: false }),
  getBook: async () => void server.asked++,
}));

const item = (id: string, over: Partial<FeedItem> = {}): FeedItem => ({ book_id: id, edition_id: `e-${id}`, title: `Title ${id}`, author: "A. Writer", owner_handle: "writer", pages: [1, 2, 4], drawing: false, mine: false, saved: false, ...over });
const ME: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {} };

async function open(document: object = {}, me = ME) {
  const page = emptyPage({ window: addressed("/feed"), document });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  const list = { scrollTop: 0, clientHeight: 800, scrollHeight: 4000, style: { setProperty: () => {} }, getBoundingClientRect: () => ({ height: 800 }), querySelectorAll: () => [], querySelector: () => ({ offsetTop: 0 }), addEventListener: () => {}, removeEventListener: () => {} };
  const s = stage(FeedScreen, {}, [[MeContext, me]], () => list);
  await s.settle();
  const card = (id: string) => s.all(FeedCard).map((c) => c.props as unknown as Parameters<typeof FeedCard>[0]).find((c) => c.item.book_id === id)!;
  return { ...s, card, share: (id: string) => (card(id).share as ReactElement<ShareButtonProps> | null | undefined) ?? null };
}

beforeEach(() => {
  server.items = [item("a"), item("b", { mine: true })];
  server.asked = 0;
  Object.assign(FEATURES, { share: true });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  return () => vi.unstubAllGlobals();
});

describe("Share on the cards of the feed", () => {
  it("is of the manga on the card and the page that it stands on, on one's own too, and asks the server nothing", async () => {
    const s = await open();
    expect(s.share("a")!.type).toBe(ShareButton);
    expect(s.share("a")!.props).toMatchObject({ page: 1, book: { id: "a", title: "Title a", author: "A. Writer", owner_handle: "writer", visibility: "public", feed_edition_id: "e-a" } });
    s.card("a").onPage(4);
    s.draw();
    expect(s.share("a")!.props.page).toBe(4);
    expect(s.share("b")!.props).toMatchObject({ page: 1, book: { id: "b", mine: true } });
    expect(server.asked).toBe(0);
  });

  it("says who may read the name of a file as the title: the maker of the card, and the site owner on each", async () => {
    server.items = [item("a"), item("b", { mine: true, title_for_others: "Untitled book" })];
    const told = async (me = ME) => {
      const s = await open({}, me);
      return ["a", "b"].map((id) => s.share(id)!.props.book).map((b) => [b.can_edit, b.title_for_others]);
    };
    expect(await told()).toEqual([[false, undefined], [true, "Untitled book"]]);
    expect(await told({ ...ME, user: { id: "u0", role: "owner" } as MeState["user"] })).toEqual([[true, undefined], [true, "Untitled book"]]);
    expect(await told({ ...ME, status: "loading" })).toEqual([[true, undefined], [true, "Untitled book"]]); // nobody knows yet whether it is the site owner
  });

  it("stands between Save and the menu", async () => {
    const s = await open();
    const card = stage(FeedCard, { ...s.card("a"), save: "SAVE", share: "SHARE", menu: "MENU" }, [[MeContext, ME]]);
    const more = card.all("div").find((d) => JSON.stringify(d.props.children) === JSON.stringify(["SAVE", "SHARE", "MENU"]));
    expect(more).toBeTruthy();
  });

  it.each([
    ["Email in the menu", { protocol: "mailto:", pathname: "" }, true],
    ["a link that leaves the feed", { protocol: "https:", pathname: "/books/a" }, false],
  ])("a press on %s: does the address go on following the page?", async (_, link, follows) => {
    let click = (_: object) => {};
    const s = await open({ addEventListener: (type: string, run: typeof click) => void (type === "click" && (click = run)) });
    vi.stubGlobal("Element", class {});
    click({ target: Object.assign(new Element(), { closest: () => ({ target: "", ...link }) }) });
    s.card("a").onPage(4);
    s.draw();
    (window as unknown as { later: () => void }).later();
    expect(window.location.search.includes("page=4")).toBe(follows);
  });

  it("is not there while sharing is off", async () => {
    Object.assign(FEATURES, { share: false });
    expect((await open()).share("a")).toBeNull();
  });
});
