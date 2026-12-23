import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedItem } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { leaveSave } from "@/lib/pendingSave";
import { addressed, elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { Button } from "@/components/ui";
import { CardMenu, type CardMenuProps } from "./CardMenu";
import { FeedCard } from "./FeedCard";
import { FeedNote } from "./FeedEnd";
import { FeedScreen } from "./FeedScreen";
import type { SaveButtonProps } from "./SaveButton";
import { sendSave } from "./sendSave";

// What the feed gives to Save and to the menu on each card, that it keeps what Save says, the card it opens on after a book, where it stands when it
// is opened anew, and what Try again asks.
const server = vi.hoisted(() => ({ items: [] as unknown[], search: "", later: null as Promise<unknown> | null, asks: 0, away: false, saving: null as Promise<unknown> | null }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(server.search) }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  saveBook: () => server.saving,
  getFeed: async (from: { cursor?: string }) => {
    server.asks++;
    if (server.away) throw new Error("no answer");
    return from.cursor ? server.later : { items: server.items, next_cursor: server.later && "more", has_newer: false };
  },
}));

const item = (id: string, over: Partial<FeedItem> = {}): FeedItem => ({ book_id: id, edition_id: `e-${id}`, title: id, author: "", owner_handle: "writer", pages: [1, 2, 3], drawing: false, mine: false, saved: false, ...over });
const ME: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {} };

async function open(search: string, me = ME) {
  server.search = search;
  const site = addressed(`/feed${search}`);
  const page = emptyPage({ window: site });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  const list = { scrollTop: 0, clientHeight: 800, scrollHeight: 4000, style: { setProperty: () => {} }, getBoundingClientRect: () => ({ height: 800 }), querySelectorAll: () => [], querySelector: (slot: string) => ({ offsetTop: 800 * Number(/\d+/.exec(slot)![0]) }), addEventListener: () => {}, removeEventListener: () => {} };
  const s = stage(FeedScreen, {}, [[MeContext, me]], () => list);
  await s.settle();
  const cards = () => s.all(FeedCard).map((c) => c.props as unknown as Parameters<typeof FeedCard>[0]);
  return { ...s, list, cards, site, save: (id: string) => elementsWith(cards().find((c) => c.item.book_id === id)!.save, "bookId")[0].props as unknown as SaveButtonProps };
}

beforeEach(() => {
  server.later = null;
  server.saving = null;
  server.asks = 0;
  server.away = false;
  server.items = [item("a"), item("b", { saved: true }), item("c")];
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  return () => vi.unstubAllGlobals();
});

describe("Save on the cards of the feed", () => {
  it("knows its manga, the page to come back to, and whether its card is the one on the screen", async () => {
    const s = await open("?book=a&page=2");
    expect(s.save("a")).toMatchObject({ bookId: "a", saved: false, mine: false, next: "/feed?book=a&page=2", current: true });
    expect(s.save("b")).toMatchObject({ bookId: "b", saved: true, next: "/feed?book=b&page=1", current: false });
    s.cards()[0].onPage(3);
    await s.settle();
    expect(s.save("a").next).toBe("/feed?book=a&page=3");
  });

  it("is the way to the book page on their own", async () => {
    server.items = [item("c", { mine: true })];
    expect((await open("")).save("c")).toMatchObject({ mine: true, bookHref: "/books/c" });
  });

  it("the list keeps what it says, for that manga only", async () => {
    const s = await open("");
    s.save("a").onChange(true);
    await s.settle();
    expect([s.save("a").saved, s.save("b").saved]).toEqual([true, true]);
    s.save("b").onChange(false);
    await s.settle();
    expect([s.save("a").saved, s.save("b").saved]).toEqual([true, false]);
  });

  it("a list that is asked for anew is the server's word again", async () => {
    const s = await open("?book=a");
    s.save("a").onChange(true);
    await s.settle();
    server.search = "?book=b";
    s.site.go("/feed?book=b");
    s.draw();
    await s.settle();
    expect(s.save("a").saved).toBe(false);
  });
});

describe("the menu on the cards of the feed", () => {
  const menu = (s: Awaited<ReturnType<typeof open>>, id: string) => s.cards().find((c) => c.item.book_id === id)!.menu as ReactElement<CardMenuProps> | undefined;
  it("is on somebody else's manga, for a guest too, and not on their own", async () => {
    server.items = [item("a"), item("b", { mine: true })];
    const s = await open("");
    expect(menu(s, "a")).toMatchObject({ type: CardMenu, props: { bookId: "a", current: true } });
    expect(menu(s, "b")).toBeUndefined();
  });
  it("knows that its card has left the screen", async () => {
    const s = await open("?book=a&after=1");
    expect([menu(s, "a")!.props.current, menu(s, "b")!.props.current]).toEqual([false, true]);
  });
  it("a manga that has gone by the time it is reported leaves its card", async () => {
    const s = await open("");
    menu(s, "a")!.props.onGone();
    await s.settle();
    expect(s.cards().map((c) => c.item.book_id)).not.toContain("a");
    expect(s.props(FeedNote)!.title).toBe("This manga is not here any more.");
  });
});

describe("a save that is under way when the list is asked for", () => {
  it("is newer than what the list says, and so is how it ends", async () => {
    let done = (_: unknown) => {};
    server.items = [item("a"), item("b")];
    server.saving = new Promise((r) => (done = r));
    void sendSave("a", true, () => {});
    const s = await open("");
    expect([s.save("a").saved, s.save("b").saved]).toEqual([true, false]);
    done({ saved: false }); // whatever the server says in the end
    await s.settle();
    expect(s.save("a").saved).toBe(false);
  });
});

describe("the mark of a sign-in that began with Save", () => {
  beforeEach(() => vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }));
  it("goes without a new question for the list, also when the person has done nothing yet", async () => {
    const s = await open("?book=a&page=2&back=save0a1b2c3d");
    s.site.go("/feed?book=a&page=2");
    server.search = "?book=a&page=2";
    s.draw();
    await s.settle();
    expect(server.asks).toBe(1);
  });
  it("stays when the feed writes its address, and the list is not asked for again when it goes", async () => {
    leaveSave("a", "back=save0a1b2c3d", Date.now());
    const s = await open("?book=a&page=2&back=save0a1b2c3d");
    expect([s.save("a").next, server.asks]).toEqual(["/feed?book=a&page=2", 1]);
    s.cards()[0].onPage(3);
    await s.settle();
    s.site.later();
    expect(s.site.location.search).toBe("?book=a&page=3&back=save0a1b2c3d");
    s.site.go("/feed?book=a&page=3");
    server.search = "?book=a&page=3";
    s.draw();
    await s.settle();
    expect([server.asks, s.save("a").next]).toEqual([1, "/feed?book=a&page=3"]);
    s.cards()[0].onPage(1);
    await s.settle();
    s.site.later();
    expect(s.site.location.search).toBe("?book=a&page=1");
  });
});

describe("the feed opened anew", () => {
  it("from a later card stands at its top at once: the answer can be there before the browser has drawn the empty list", async () => {
    const s = await open("?book=a");
    s.list.scrollTop = 1600;
    server.search = "";
    s.site.go("/feed");
    s.draw();
    await s.settle();
    expect([s.list.scrollTop, s.cards()[0].current, server.asks]).toEqual([0, true, 2]);
  });
  it("Try again after the server was away also asks who is here; when that is known, only for the feed", async () => {
    server.away = true;
    for (const [status, questions] of [["offline", 1], ["ready", 0]] as const) {
      server.asks = 0;
      const refresh = vi.fn(async () => {});
      const s = await open("", { ...ME, status, refresh });
      const again = s.all(Button).find((b) => b.props.children === "Try again")!;
      expect(refresh).not.toHaveBeenCalled();
      (again.props.onClick as () => void)();
      await s.settle();
      expect([refresh.mock.calls.length, server.asks], status).toEqual([questions, 2]);
    }
  });
});

describe("the manga after a book", () => {
  const current = (s: Awaited<ReturnType<typeof open>>) => s.cards().find((c) => c.current)?.item.book_id;
  it("is on the screen, and the book stands above it", async () => {
    const s = await open("?book=a&after=1");
    expect([current(s), s.list.scrollTop]).toEqual(["b", 800]);
    expect(s.save("b").current).toBe(true);
    expect(s.save("a").current).toBe(false);
  });
  it("is found once: the next answer leaves the list where the person has it by then", async () => {
    let come = (_: unknown) => {};
    server.later = new Promise((r) => (come = r));
    const s = await open("?book=a&after=1");
    s.list.scrollTop = 1600;
    come({ items: [item("d")], next_cursor: null, has_newer: false });
    await s.settle();
    expect(s.list.scrollTop).toBe(1600);
  });
  it("is the first one when the book is not in the feed, and the end after the last", async () => {
    const top = await open("?book=gone&after=1");
    expect([current(top), top.list.scrollTop]).toEqual(["a", 0]);
    server.items = [item("a")];
    const end = await open("?book=a&after=1");
    expect([current(end), end.list.scrollTop]).toEqual([undefined, 800]);
  });
});
