import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookStatus, LibraryBook } from "@/lib/api";
import { Stand } from "./Stand";

function book(id: string, title: string): LibraryBook {
  return {
    id,
    title,
    author: "Oscar Wilde",
    status: "parsed" as BookStatus,
    error: null,
    page_count: 40,
    word_count: 9000,
    section_count: 3,
    parser: "pymupdf",
    parse_job_id: null,
    created_at: "2026-12-18T00:00:00Z",
    latest_edition: { id: `e-${id}`, status: "complete", page_total: 18, pages_accepted: 18 },
  };
}

const html = renderToStaticMarkup(
  createElement(Stand, { books: [book("a", "Alpha"), book("b", "Beta"), book("c", "Gamma")], onPick: () => undefined }),
);

/** Every roving stop of the shelf, in order: [data-stop, tabindex]. */
const stops = [...html.matchAll(/<(?:button|a)\b[^>]*>/g)]
  .map((m) => m[0])
  .filter((tag) => tag.includes("data-stop="))
  .map((tag) => [tag.match(/data-stop="([^"]*)"/)?.[1], tag.match(/tabindex="([^"]*)"/)?.[1]]);

describe("Stand", () => {
  it("the volumes and then the Add a book slot are the stops along the shelf", () => {
    expect(stops.map(([id]) => id)).toEqual(["a", "b", "c", "add"]);
  });

  it("one stop is in the tab order: the first volume", () => {
    expect(stops).toEqual([
      ["a", "0"],
      ["b", "-1"],
      ["c", "-1"],
      ["add", "-1"],
    ]);
  });

  it("a volume that is picked up keeps its slot, marked out (only that one)", () => {
    const out = renderToStaticMarkup(
      createElement(Stand, { books: [book("a", "Alpha"), book("b", "Beta")], onPick: () => undefined, outId: "b" }),
    );
    const tags = [...out.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
    expect(tags.filter((t) => t.includes('data-out="true"')).map((t) => t.match(/data-stop="([^"]*)"/)?.[1])).toEqual(["b"]);
    expect(html).not.toContain("data-out");
  });

  it("the Add a book slot stays a link to /upload", () => {
    const add = html.match(/<a\b[^>]*data-stop="add"[^>]*>/)?.[0] ?? "";
    expect(add).toContain('href="/upload"');
    expect(add).toContain('aria-label="Add a book"');
  });
});
