import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LibraryBook } from "@/lib/api";
import { SavedRow, type SavedRowProps } from "./SavedRow";
import type { ShelfBook } from "./spine";

const manga = (id: string, title: string, handle: string): ShelfBook =>
  ({
    id, title, author: "Rudyard Kipling", status: "parsed", error: null, page_count: 40, word_count: 9000, section_count: 2, created_at: "2026-12-18T00:00:00Z",
    owner_handle: handle, visibility: "public", mine: false, saved: true, can_edit: false, can_make: false, can_see_source: false,
    latest_edition: { id: `e-${id}`, status: "complete", page_total: 35, pages_accepted: 35 },
  }) as LibraryBook;

const show = (over: Partial<SavedRowProps> = {}) => renderToStaticMarkup(createElement(SavedRow, { books: [], failed: false, onRetry: () => undefined, onPick: () => undefined, ...over })).replace(/&#x27;/g, "'");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const ways = (html: string) => [...html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/g)].map((m) => [m[1], /href="([^"]*)"/.exec(m[2])?.[1] ?? "", text(m[3])]);

describe("the shelf's second row", () => {
  it("is 02 Saved from the feed, a section named by its own plate", () => {
    const html = show({ books: [manga("justso", "Three Just So Stories", "reader_one")] });
    expect(html).toMatch(/<section aria-labelledby="shelf-saved"/);
    expect(html).toMatch(/>02<\/span><h2 id="shelf-saved"[^>]*>Saved from the feed<\/h2>/);
    expect(html).not.toContain("shelf-made");
  });

  it("the volumes are the only stops of its arrow keys, one of them in the tab order, and a bookend closes it, on a phone too", () => {
    const html = show({ books: [manga("justso", "Three Just So Stories", "reader_one"), manga("jataka", "Thirteen Jataka Tales", "reader_two")] });
    expect([...html.matchAll(/data-stop="([^"]*)" [^>]*tabindex="([^"]*)"/g)].map((m) => [m[1], m[2]])).toEqual([["justso", "0"], ["jataka", "-1"]]);
    expect(html).toMatch(/class="[^"]*bookend[^"]*lastEnd/);
    expect(html).not.toContain("Add a book");
    expect(html).not.toContain("Room for more");
  });

  it("empty: what belongs here, and the way to it", () => {
    const html = show();
    expect(text(html)).toBe("02 Saved from the feed Save a manga from the feed and it stands here. Go to the feed");
    expect(ways(html)).toEqual([["a", "/feed", "Go to the feed"]]);
  });

  it("before its answer it is the bare shelf with its plate: no word of an empty row, and nothing to press", () => {
    const html = show({ books: null });
    expect(text(html)).toBe("02 Saved from the feed");
    expect(ways(html)).toEqual([]);
  });

  it("could not be loaded: one line in its own place, and it can be asked again", () => {
    const html = show({ books: null, failed: true });
    expect(text(html)).toBe("02 Saved from the feed Your saved manga could not be loaded. Try again");
    expect(ways(html).map(([tag, , words]) => [tag, words])).toEqual([["button", "Try again"]]);
    expect(html).toMatch(/role="alert"/);
  });

  it("volumes that are there stay when a later question fails", () => {
    const html = show({ books: [manga("justso", "Three Just So Stories", "reader_one")], failed: true });
    expect(html).toContain('data-stop="justso"');
    expect(html).not.toContain("could not be loaded");
  });

  it("alone on the stand it is the first row", () => {
    expect(text(show({ number: "01" }))).toMatch(/^01 Saved from the feed/);
  });
});
