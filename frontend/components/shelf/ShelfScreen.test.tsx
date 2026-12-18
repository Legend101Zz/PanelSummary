import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookStatus, LibraryBook } from "@/lib/api";
import { SHELF_LOAD_ERROR, limitsSentence } from "@/lib/words";
import { ShelfView } from "./ShelfScreen";

const BOOK: LibraryBook = {
  id: "a",
  title: "Four Tales",
  author: "Hans Christian Andersen",
  status: "parsed" as BookStatus,
  error: null,
  page_count: 40,
  word_count: 9000,
  section_count: 3,
  parser: "pymupdf",
  parse_job_id: null,
  created_at: "2026-12-18T00:00:00Z",
  latest_edition: { id: "e", status: "complete", page_total: 18, pages_accepted: 18 },
};

const view = (books: LibraryBook[] | null, error: { message: string; offline: boolean } | null) =>
  renderToStaticMarkup(createElement(ShelfView, { books, error, onRetry: () => undefined, onPick: () => undefined }));

const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("ShelfView when the shelf could not be loaded", () => {
  it("offline before any book arrived: the title, the limits and the offline band, no count and no key hints", () => {
    const html = unescape(view(null, { message: SHELF_LOAD_ERROR, offline: true }));
    expect(html).toContain(">My shelf</h1>");
    expect(html).toContain(limitsSentence());
    expect(html).toContain("Try again");
    expect(html).not.toMatch(/volumes? made by you/);
    expect(html).not.toContain("Move along the shelf");
    expect(html).not.toContain("data-stop");
  });

  it("a load error: the title, the limits and the error, no count and no key hints", () => {
    const html = unescape(view(null, { message: SHELF_LOAD_ERROR, offline: false }));
    expect(html).toContain(">My shelf</h1>");
    expect(html).toContain(limitsSentence());
    expect(html).toContain(SHELF_LOAD_ERROR);
    expect(html).not.toMatch(/volumes? made by you/);
    expect(html).not.toContain("Move along the shelf");
  });

  it("books already on the shelf stay, with their count, under the offline band", () => {
    const html = unescape(view([BOOK], { message: SHELF_LOAD_ERROR, offline: true }));
    expect(html).toContain("1 volume made by you.");
    expect(html).toContain("Move along the shelf");
    // all four arrows: up and down go to the nearest volume on the line above or below
    for (const arrow of ["←", "→", "↑", "↓"]) expect(html).toContain(`>${arrow}</kbd>`);
    expect(html).toContain('data-stop="a"');
    expect(html).toContain("Try again");
  });
});
