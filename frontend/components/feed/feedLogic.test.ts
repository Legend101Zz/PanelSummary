import { describe, expect, it } from "vitest";
import type { FeedItem } from "@/lib/api";
import { append, cardAfter, dragTurns, feedHref, holdsArt, nextMangaHref, pageShown, readFeedPlace, turned, wantsMore } from "./feedLogic";

const item = (id: string, over: Partial<FeedItem> = {}): FeedItem => ({ book_id: id, edition_id: `e-${id}`, title: id, author: "", owner_handle: "sample", pages: [1, 2, 3], drawing: false, mine: false, saved: false, ...over });
const ids = (items: FeedItem[]) => items.map((i) => i.book_id);

describe("append", () => {
  it("puts the new manga after the ones that are there", () => {
    expect(ids(append([item("a")], [item("b"), item("c")]))).toEqual(["a", "b", "c"]);
  });
  it("shows no book twice: not one that is there already, and not one that an answer holds twice", () => {
    const have = [item("a", { title: "first" }), item("b")];
    const all = append(have, [item("b"), item("c"), item("a", { title: "again" }), item("c")]);
    expect(ids(all)).toEqual(["a", "b", "c"]);
    expect(all[0].title).toBe("first");
  });
});

describe("holdsArt", () => {
  it("is the current card and one on each side, never more than three", () => {
    expect([0, 1, 2, 3, 4, 5].filter((i) => holdsArt(i, 3))).toEqual([2, 3, 4]);
    expect([0, 1, 2, 3].filter((i) => holdsArt(i, 0))).toEqual([0, 1]);
  });
});

describe("wantsMore", () => {
  it("asks from the third card before the end", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].filter((i) => wantsMore(i, 8, "next"))).toEqual([5, 6, 7]);
  });
  it("asks nothing when there is nothing after this", () => {
    expect(wantsMore(7, 8, null)).toBe(false);
  });
  it("asks for a short list, and for an answer that held nothing", () => {
    expect(wantsMore(0, 2, "next")).toBe(true);
    expect(wantsMore(0, 0, "next")).toBe(true);
  });
});

describe("dragTurns", () => {
  it("turns after a third of the page, to the left for the next page", () => {
    expect(dragTurns(-125, 372)).toBe(1);
    expect(dragTurns(125, 372)).toBe(-1);
    expect(dragTurns(-124, 372)).toBe(0);
    expect(dragTurns(0, 372)).toBe(0);
  });
  it("never turns on 48 px or less, on however small a page", () => {
    expect(dragTurns(-48, 90)).toBe(0);
    expect(dragTurns(-49, 90)).toBe(1);
  });
});

describe("the page that is shown", () => {
  const book = item("a", { pages: [1, 2, 4, 6] });
  it("is the one asked for when it is drawn, else the first drawn one", () => {
    expect(pageShown(book, 4)).toBe(4);
    expect(pageShown(book, 3)).toBe(1);
    expect(pageShown(book, undefined)).toBe(1);
    expect(pageShown(item("b", { pages: [2, 3] }), 1)).toBe(2);
  });
  it("turns over pages that are not drawn, and stops at both ends", () => {
    expect(turned(book.pages, 2, 1)).toBe(4);
    expect(turned(book.pages, 4, -1)).toBe(2);
    expect(turned(book.pages, 6, 1)).toBeNull();
    expect(turned(book.pages, 1, -1)).toBeNull();
  });
});

describe("the address", () => {
  it("names the book and the page", () => {
    expect(feedHref("1299c0bd0f84fc7722eeb820", 3)).toBe("/feed?book=1299c0bd0f84fc7722eeb820&page=3");
    expect(feedHref("1299c0bd0f84fc7722eeb820")).toBe("/feed?book=1299c0bd0f84fc7722eeb820");
    expect(feedHref("a&b=c", 2)).toBe("/feed?book=a%26b%3Dc&page=2");
  });
  it("can ask for the manga after a book", () => {
    expect(nextMangaHref("a&b=c")).toBe("/feed?book=a%26b%3Dc&after=1");
    expect(readFeedPlace("?book=b&after=1")).toEqual({ book: "b", page: 1, after: true });
    for (const after of ["0", "", "2", "true"]) expect(readFeedPlace(`?book=b&after=${after}`).after).toBe(false);
  });
  it("after a book: on the second card when that book is the first, on the first one when it is not in the feed", () => {
    const [a, b] = [item("a"), item("b")];
    expect(cardAfter([a, b], "a")).toBe(1);
    expect(cardAfter([a], "a")).toBe(1); // the end: there is nothing after it
    expect(cardAfter([b, a], "a")).toBe(0);
  });
  it("is read back", () => {
    expect(readFeedPlace("?book=1299c0bd0f84fc7722eeb820&page=3")).toEqual({ book: "1299c0bd0f84fc7722eeb820", page: 3, after: false });
    const href = feedHref("a&b=c", 2);
    expect(readFeedPlace(href.slice(href.indexOf("?")))).toEqual({ book: "a&b=c", page: 2, after: false });
  });
  it("is the top of the feed and page 1 when it says nothing or nonsense", () => {
    expect(readFeedPlace("")).toEqual({ book: null, page: 1, after: false });
    expect(readFeedPlace("?book=&page=0")).toEqual({ book: null, page: 1, after: false });
    for (const page of ["-2", "x", "2.5", "1e3x", ""]) expect(readFeedPlace(`?book=b&page=${page}`)).toEqual({ book: "b", page: 1, after: false });
  });
});
