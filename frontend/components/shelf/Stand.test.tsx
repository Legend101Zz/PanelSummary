import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BookStatus, LibraryBook } from "@/lib/api";
import { stage } from "@/lib/testing/stage";
import { Stand, StandBooks, StandFrame } from "./Stand";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));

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
    owner_handle: "sample_owner", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true,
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

  it("carries the hooks the look check reads: one data-lamp (the lamp button), and data-plate-row on the plate's row (the stand's own data-plate is the mode)", () => {
    expect(html.match(/data-lamp=""/g)).toHaveLength(1);
    expect(html.match(/data-plate-row=""/g)).toHaveLength(1);
    expect(html).toContain('data-plate="always"');
  });
});

describe("the stand of public manga (a person who cannot make)", () => {
  const publicHtml = renderToStaticMarkup(
    createElement(Stand, { books: [{ ...book("a", "Alpha"), mine: false, can_edit: false, can_make: false }, book("b", "Beta")], onPick: () => undefined, title: "Public manga", addSlot: false }),
  );

  it("is titled Public manga, not Made by you", () => {
    expect(publicHtml).toContain("Public manga");
    expect(publicHtml).not.toContain("Made by you");
    expect(html).toContain("Made by you");
  });

  it("has no Add a book slot and no link to /upload; the volumes are the only stops", () => {
    expect(publicHtml).not.toContain("Add a book");
    expect(publicHtml).not.toContain('href="/upload"');
    const publicStops = [...publicHtml.matchAll(/<(?:button|a)\b[^>]*>/g)].map((m) => m[0]).filter((tag) => tag.includes("data-stop=")).map((tag) => tag.match(/data-stop="([^"]*)"/)?.[1]);
    expect(publicStops).toEqual(["a", "b"]);
  });
});

describe("Room for more", () => {
  it("Room for more is the maker's only", () => {
    const books = [book("a", "Alpha"), book("b", "Beta")];
    expect(renderToStaticMarkup(createElement(Stand, { books, onPick: () => undefined, addSlot: false }))).not.toContain("Room for more");
    expect(renderToStaticMarkup(createElement(Stand, { books, onPick: () => undefined }))).toContain("Room for more");
  });
});

describe("the lamp on the stand", () => {
  it("StandFrame holds exactly one lamp button, in both plate modes", () => {
    for (const plate of ["always", "wide"] as const) {
      const out = renderToStaticMarkup(createElement(StandFrame, { plate, children: createElement("p", null, "inside") }));
      expect(out.match(/<button\b[^>]*data-lamp=""/g), plate).toHaveLength(1);
      expect(out.match(/data-lamp=""/g), plate).toHaveLength(1);
      expect(out).toContain('aria-label="Turn the lamp on (dark theme)"');
    }
  });

  it("the lamp comes after the shelf in the page, so the shelf's own stop is reached first by Tab", () => {
    const out = renderToStaticMarkup(createElement(StandFrame, { children: createElement("p", null, "inside") }));
    expect(out.indexOf("inside")).toBeGreaterThan(-1);
    expect(out.indexOf("inside")).toBeLessThan(out.indexOf("data-lamp"));
  });

  it("the light is its own hidden layer, apart from the lamp", () => {
    const out = renderToStaticMarkup(createElement(StandFrame, { children: createElement("p", null, "inside") }));
    expect(out).toMatch(/<div[^>]*aria-hidden="true"[^>]*data-light=""/);
  });
});

describe("the arrow keys over two rows", () => {
  /** A stop as the page lays it out: in its row, which stands in its section on the stand. */
  const onStand = (rows: [number, string[]][]) => {
    const wall = { hasAttribute: (name: string) => name === "data-stand" };
    const focused: string[] = [];
    const stops = rows.flatMap(([top, ids]) => {
      const row = { offsetTop: top, offsetLeft: 20, offsetParent: wall, hasAttribute: () => false };
      return ids.map((id, i) => ({ dataset: { stop: id }, offsetTop: 66, offsetLeft: i * 100, offsetWidth: 90, offsetHeight: 270, offsetParent: row, hasAttribute: () => false, focus: () => void focused.push(id) }));
    });
    return { stops, focused, stand: { querySelectorAll: () => stops } };
  };
  const page = onStand([[56, ["a", "b", "c"]], [472, ["x", "y"]]]);
  const press = (row: string[], from: string, key: string) => {
    const own = page.stops.filter((s) => row.includes(s.dataset.stop));
    const rowEl = { querySelectorAll: () => own, closest: () => page.stand };
    const s = stage(StandBooks, { books: row.map((id) => book(id, id)), onPick: () => undefined, addSlot: false }, [], (el) => (el.props.onKeyDown ? rowEl : null));
    const keyed = s.all("div").find((d) => d.props.onKeyDown)!;
    page.focused.length = 0;
    (keyed.props.onKeyDown as (e: object) => void)({ key, target: page.stops.find((x) => x.dataset.stop === from), currentTarget: rowEl, preventDefault: () => undefined });
    return page.focused;
  };
  it("down from the first row goes to the volume under it in the second, and up goes back", () => {
    expect(press(["a", "b", "c"], "b", "ArrowDown")).toEqual(["y"]);
    expect(press(["a", "b", "c"], "c", "ArrowDown")).toEqual(["y"]);
    expect(press(["x", "y"], "x", "ArrowUp")).toEqual(["a"]);
  });
  it("left, right, Home and End stay on their row", () => {
    expect(press(["a", "b", "c"], "c", "ArrowRight")).toEqual(["c"]);
    expect(press(["x", "y"], "x", "ArrowLeft")).toEqual(["x"]);
    expect(press(["x", "y"], "x", "End")).toEqual(["y"]);
  });
});
