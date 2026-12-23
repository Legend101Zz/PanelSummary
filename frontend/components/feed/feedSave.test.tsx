import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedItem } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { FeedCard } from "./FeedCard";
import { FeedScreen } from "./FeedScreen";
import type { SaveButtonProps } from "./SaveButton";

// What the feed gives to Save on each card, that it keeps what Save says, and the card it opens on after a book.
const server = vi.hoisted(() => ({ items: [] as unknown[], search: "", later: null as Promise<unknown> | null }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(server.search) }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), getFeed: async (from: { cursor?: string }) => (from.cursor ? server.later : { items: server.items, next_cursor: server.later && "more", has_newer: false }) }));

const item = (id: string, over: Partial<FeedItem> = {}): FeedItem => ({ book_id: id, edition_id: `e-${id}`, title: id, author: "", owner_handle: "writer", pages: [1, 2, 3], drawing: false, mine: false, saved: false, ...over });
const ME: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {} };

async function open(search: string) {
  server.search = search;
  const page = emptyPage({ window: { location: { search } } });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  const list = { scrollTop: 0, clientHeight: 800, querySelectorAll: () => [], querySelector: (slot: string) => ({ offsetTop: 800 * Number(/\d+/.exec(slot)![0]) }), addEventListener: () => {}, removeEventListener: () => {} };
  const s = stage(FeedScreen, {}, [[MeContext, ME]], () => list);
  await s.settle();
  const cards = () => s.all(FeedCard).map((c) => c.props as unknown as Parameters<typeof FeedCard>[0]);
  return { ...s, list, cards, save: (id: string) => elementsWith(cards().find((c) => c.item.book_id === id)!.save, "bookId")[0].props as unknown as SaveButtonProps };
}

beforeEach(() => {
  server.later = null;
  server.items = [item("a"), item("b", { saved: true }), item("c")];
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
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
    (window.location as { search: string }).search = "?book=b";
    s.draw();
    await s.settle();
    expect(s.save("a").saved).toBe(false);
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
