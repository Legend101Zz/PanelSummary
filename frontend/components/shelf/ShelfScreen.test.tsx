import { readFileSync } from "node:fs";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BookStatus, LibraryBook } from "@/lib/api";
import { SHELF_LOAD_ERROR, limitsSentence } from "@/lib/words";
import { NightLamp } from "./Lamp";
import { MeContext, type MeState } from "@/lib/me";
import { PublicShelf, ShelfLoading, ShelfScreen, ShelfView, type ShelfViewProps } from "./ShelfScreen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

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
  owner_handle: "sample_owner", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true,
  latest_edition: { id: "e", status: "complete", page_total: 18, pages_accepted: 18 },
};

const view = (books: LibraryBook[] | null, error: { message: string; offline: boolean } | null) =>
  renderToStaticMarkup(createElement(ShelfView, { books, error, onRetry: () => undefined, onPick: () => undefined }));

const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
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

  it("the stand is drawn under the error with no books on it, so the books arrive onto it (the page does not rearrange)", () => {
    for (const offline of [true, false]) {
      const html = unescape(view(null, { message: SHELF_LOAD_ERROR, offline }));
      expect(html.match(/data-stand=/g)).toHaveLength(1);
      expect(html).toContain('data-plate="always"');
      expect(html).toContain("Made by you");
      expect(html.match(/data-lamp=""/g)).toHaveLength(1);
      // nothing to pick, add or read on it: no book, no Add a book slot, no Room for more, no bookend, no key hints, no count
      expect(html).not.toContain("data-stop");
      expect(html).not.toContain("Add a book");
      expect(html).not.toContain("Room for more");
      expect(html).not.toContain("Tap a volume");
      expect(html).not.toContain("Move along the shelf");
      // the error words and Try again come first in the page, before the title column and the stand
      expect(html.indexOf("Try again")).toBeLessThan(html.indexOf("<h1"));
      expect(html.indexOf("<h1")).toBeLessThan(html.indexOf("data-stand="));
      // the stand is the same one: its section is hidden from assistive technology while it holds nothing
      expect(html).toMatch(/<section aria-hidden="true"/);
    }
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

describe("PublicShelf: a guest's shelf", () => {
  const reader = (b: LibraryBook): LibraryBook => ({ ...b, mine: false, can_edit: false, can_make: false, can_see_source: false });
  const stopped = reader({ ...BOOK, id: "stopped", title: "Stopped Tales", latest_edition: { id: "e2", status: "failed", page_total: 18, pages_accepted: 5, provider_stop: { code: "PROVIDER_LIMIT" } } });
  const shelf = (books: LibraryBook[] | null, error: { message: string; offline: boolean } | null = null) =>
    unescape(renderToStaticMarkup(createElement(PublicShelf, { books, error, onRetry: () => undefined, onPick: () => undefined })));

  it("one stand titled Public manga with the public volumes", () => {
    const html = shelf([reader(BOOK), stopped]);
    expect(html).toContain(">Public manga</h1>");
    expect(html.match(/Public manga/g)?.length).toBeGreaterThanOrEqual(2); // the heading and the plate of the stand
    expect(html).toContain("Four Tales");
    expect(html).toContain("Stopped Tales");
    expect(html).not.toContain("Made by you");
    expect(html.match(/data-stand=/g)).toHaveLength(1);
  });

  it("has no Add a book, no link to /upload, no limits line and no intro about volumes made by you", () => {
    const html = shelf([reader(BOOK)]);
    expect(html).not.toContain("Add a book");
    expect(html).not.toContain("/upload");
    expect(html).not.toContain(limitsSentence());
    expect(html).not.toContain("made by you");
    expect(html).not.toContain("Making your own manga opens soon.");
  });

  it("the plate on the stand shows only on a wide screen: the h1 says it on a phone", () => {
    for (const html of [shelf([reader(BOOK)]), shelf([])]) {
      expect(html).toContain('data-plate="wide"');
    }
    const maker = unescape(renderToStaticMarkup(createElement(ShelfView, { books: [BOOK], error: null, onRetry: () => undefined, onPick: () => undefined })));
    expect(maker).toContain('data-plate="always"');
  });

  it("the public h1 stays on one line on a desktop, and the not-here headings balance their lines", () => {
    const css = readFileSync(new URL("./shelf.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/\.publicH1\s*\{[^}]*white-space:\s*nowrap/);
    expect(shelf([reader(BOOK)])).toMatch(/<h1 class="[^"]*publicH1[^"]*">Public manga<\/h1>/);
    const state = readFileSync(new URL("./state.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(state).toMatch(/\.h1\s*\{[^}]*text-wrap:\s*balance/);
  });

  it("no public books: the stand says No manga to read yet.", () => {
    const html = shelf([]);
    expect(html).toContain("No manga to read yet.");
    expect(html).toContain("Public manga");
    expect(html).not.toContain("Pick up a volume");
  });

  it("a spine says nothing of why a run stopped (the shelf carries only a code, and none is shown)", () => {
    const html = shelf([stopped]);
    expect(html).not.toMatch(/MiniMax|plan ran out|refused the key|stopped with an error|PROVIDER/);
  });

  it("no word of making anywhere on it", () => {
    const html = shelf([reader(BOOK), stopped]);
    expect(html).not.toMatch(/Resume drawing|Generate manga|Retry failed pages|Start drawing|Make your own manga/);
  });

  it("the public shelf that could not load draws the same stand with no books on it", () => {
    for (const html of [shelf(null, { message: SHELF_LOAD_ERROR, offline: false }), shelf(null, { message: SHELF_LOAD_ERROR, offline: true })]) {
      expect(html.match(/data-stand=/g)).toHaveLength(1);
      expect(html).toContain('data-plate="wide"');
      expect(html.match(/data-lamp=""/g)).toHaveLength(1);
      expect(html).not.toContain("data-stop");
      expect(html).not.toContain("Room for more");
      expect(html).not.toContain("No manga to read yet.");
    }
  });

  it("the load error still shows, with the offline band when the server cannot be reached", () => {
    expect(shelf(null, { message: SHELF_LOAD_ERROR, offline: false })).toContain(SHELF_LOAD_ERROR);
    const html = shelf(null, { message: SHELF_LOAD_ERROR, offline: true });
    expect(html).toContain("Try again");
    expect(html).not.toContain("No manga to read yet.");
  });
});

describe("ShelfView for the maker keeps its own controls", () => {
  it("the Add a book button, the slot and the limits stay; a view with canAdd off has none of them", () => {
    const maker = unescape(view([BOOK], null));
    expect(maker).toContain("Add a book");
    expect(maker).toContain(limitsSentence());
    const noAdd = unescape(renderToStaticMarkup(createElement(ShelfView, { books: [BOOK], error: null, canAdd: false, onRetry: () => undefined, onPick: () => undefined })));
    expect(noAdd).not.toContain("Add a book");
    expect(noAdd).not.toContain('href="/upload"');
  });
});

describe("My shelf of a member who cannot make manga", () => {
  const ME = (making: "owner" | "open"): MeState => ({ status: "ready", user: { id: "u1" } as MeState["user"], signup: "open", google: true, canMake: false, making, canDelete: false, refresh: async () => {} });
  const shelf = (over: Partial<ShelfViewProps>, making: "owner" | "open" = "owner") =>
    unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: ME(making) }, createElement(ShelfView, { books: [], error: null, canAdd: false, own: true, onRetry: () => undefined, onPick: () => undefined, saved: createElement("p", null, "SECOND ROW"), ...over }))));
  it("reads why there is no Add a book where the limits of a PDF would be, on a phone too", () => {
    expect(shelf({})).toMatch(/<p class="[^"]*limitsLine[^"]*">Making new manga is closed right now\.<\/p>/);
    expect(shelf({}, "open")).toMatch(/<p class="[^"]*limitsLine[^"]*">Making your own manga opens soon\.<\/p>/);
    expect(shelf({ books: [BOOK] })).toContain("Making new manga is closed right now.");
    expect(shelf({ books: [BOOK] })).not.toContain(limitsSentence());
  });
  it("nobody known: nothing is claimed about making", () => {
    const html = unescape(renderToStaticMarkup(createElement(ShelfView, { books: null, error: { message: SHELF_LOAD_ERROR, offline: true }, canAdd: false, onRetry: () => undefined, onPick: () => undefined })));
    expect(html).toContain(limitsSentence());
    expect(html).not.toMatch(/closed right now|opens soon/);
  });
  it("with none of their own, the second row is the only one, and the lamp keeps clear of its longer plate", () => {
    expect(shelf({})).toContain('data-plate="saved"');
    expect(shelf({})).not.toContain("Made by you");
    expect(shelf({ books: [BOOK] })).toContain('data-plate="always"');
    // the plate's end, on both sizes of screen: longer than "Public manga"'s
    const css = readFileSync(new URL("./stand.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const px = (name: string) => [...css.matchAll(new RegExp(`${name}:\\s*(\\d+)px`, "g"))].map((m) => Number(m[1]));
    expect(Math.max(...px("--plate-end"))).toBeLessThan(px("--plate-end-saved")[0]);
    expect(css).toContain('.stand[data-plate="saved"] { --plate-end: var(--plate-end-saved); }');
    // on a phone the plate is smaller, so that it and the lamp (50 px, 12 px beside it) have room between the uprights (11 px)
    expect(css).toMatch(/@media \(max-width: 389px\) \{\s*\.labelWrap > \* \{ font-size: 16px !important; \}/);
    for (const [width, end] of [[390, px("--plate-end-saved")[2]], [360, px("--plate-end-saved")[3]]]) expect(end + 12 + 50, `${width}`).toBeLessThanOrEqual(width - 22 - 11);
  });
  it("counts what stands on it only when something does, and then says how to pick it up", () => {
    expect(shelf({})).not.toMatch(/Pick one up|Tap a volume|Move along/);
    const some = shelf({ savedCount: 2 });
    for (const words of ["2 volumes saved from the feed.", "Tap a volume to pick it up.", "Move along the shelf"]) expect(some).toContain(words);
  });
});

describe("the shelf while it loads says nothing about whose shelf it is", () => {
  it("its plate is blank: no Made by you (a guest's stand is Public manga), no Public manga, no number; hidden from assistive technology", () => {
    const html = unescape(renderToStaticMarkup(createElement(ShelfLoading)));
    expect(html).not.toContain("Made by you");
    expect(html).not.toContain("Public manga");
    expect(html).not.toContain("··");
    const plate = /<div[^>]*class="[^"]*skLabel[^"]*"[^>]*>[\s\S]*?skBlank[\s\S]*?<\/div><\/div>/.exec(html)?.[0] ?? "";
    expect(plate).toMatch(/^<div[^>]*aria-hidden="true"/);
    expect(plate).not.toMatch(/<h[1-6]\b/);
    expect(plate.replace(/<[^>]+>/g, "").trim()).toBe("");
  });
  it("the blank holds the width the words had (7.72em of title type and the 12 px gap that followed the number) and their line", () => {
    const css = readFileSync(new URL("./stand.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/\.skBlank\s*\{[^}]*display:\s*inline-block;[^}]*width:\s*calc\(7\.72em \+ 12px\)/);
  });
});

describe("the shelf's skeleton stands where the shelf will (shift-check's shelf:skeleton rows measure it)", () => {
  const css = readFileSync(new URL("./stand.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const phone = css.slice(css.indexOf("@media (max-width: 820px)"));
  it("its row is one shelf row of the real stand (--row-h), on a phone too", () => {
    expect(css).toMatch(/\.skRow\s*\{[^}]*height:\s*var\(--row-h\)/);
    expect(phone).not.toMatch(/\.skRow\s*\{[^}]*height:/);
  });
  it("on a phone its plate stands for everyone but a guest: the public shelf has none there", () => {
    expect(phone).toMatch(/:global\(html\[data-view="guest"\]\)\s*\.skLabel\s*\{[^}]*display:\s*none/);
    expect(phone.match(/\.skLabel/g)).toHaveLength(1);
  });
  it("holds the second row for a signed-in person, but not where only the saved row stood the last time", () => {
    const html = renderToStaticMarkup(createElement(ShelfLoading));
    expect(html).toMatch(/<div class="[^"]*skSecond[^"]*" aria-hidden="true">/);
    expect(count(html, /class="[^"]*skBlank/g)).toBe(2);
    const at = (rule: string) => css.indexOf(rule);
    expect(css).toMatch(/\n\.skSecond \{ display: none; \}/);
    const both = at(':global(html[data-view="maker"]) .skSecond,\n:global(html[data-view="member"]) .skSecond { display: block; }');
    expect(both).toBeGreaterThan(-1);
    expect(at(':global(html[data-view-shelf="saved"]) .skSecond { display: none; }')).toBeGreaterThan(both);
  });
  it("where nothing was made yet it has the first run's shape: its head gives way to the first run's words over a stand as wide as the page", () => {
    const html = renderToStaticMarkup(createElement(ShelfLoading));
    expect(html).toMatch(/<div class="[^"]*skFirst[^"]*" aria-hidden="true" data-reserve="first-run"><\/div>/);
    expect(html).toMatch(/<header class="[^"]*skHead[^"]*" aria-hidden="true"/);
    const sheet = readFileSync(new URL("./shelf.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(sheet).toContain('.skFirst { display: none; }');
    expect(sheet).toContain(':global(html[data-view-shelf="first"]) .skHead { display: none; }');
    // the settled shelf has neither
    expect(view([BOOK], null)).not.toMatch(/skFirst|skHead/);
  });
  it("for a guest the public shelf's title column stands in for the head: beside the stand where it is there, over it below 1364 px", () => {
    const html = renderToStaticMarkup(createElement(ShelfLoading));
    expect(html).toMatch(/<div class="[^"]*skGuest[^"]*" aria-hidden="true" data-reserve="public"><\/div>/);
    const sheet = readFileSync(new URL("./shelf.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    // the same column as the settled one's
    expect(sheet).toContain(".publicHead { flex-basis: 420px; }");
    expect(sheet).toContain(".skGuest { display: none; flex: 1 1 420px; }");
    const wide = sheet.slice(sheet.indexOf("@media (min-width: 821px) {\n  :global(html[data-view=\"guest\"])"));
    expect(wide).toMatch(/^@media \(min-width: 821px\) \{\s*:global\(html\[data-view="guest"\]\) \.skHead \{ display: none; \}\s*:global\(html\[data-view="guest"\]\) \.skFirst \{ display: block; height: 43\.2px; \}/);
    // one number for the room over and under the public stand, before and after the answer
    expect(sheet).toContain(".publicCols > .standCol { --stand-chrome: var(--public-chrome); }");
    expect(view([BOOK], null)).not.toContain("skGuest");
  });
  it("the first shelf hangs where a stand of its rows is in the middle, before and after the answer", () => {
    const hang = [...css.matchAll(/([^{}]*\.(?:h|skH)ang)\s*\{[^}]*height:\s*calc\(var\(--(drop[a-z-]*), 0px\) \+ var\(--lean\)\)/g)].map((m) => [m[1].trim(), m[2]]);
    expect(hang).toEqual([
      [".hang", "drop"],
      // the public stand and a lone saved row have one shelf; the loading view goes by what was seen last
      ['.stand[data-plate="wide"] .hang,\n.stand[data-plate="saved"] .hang', "drop-one"],
      [':global(html[data-view-shelf="saved"]) .skHang', "drop-one"],
      [':global(html[data-view="guest"]) .skHang', "drop-public"],
      [':global(html[data-view-shelf="first"]) .skHang', "drop-first"],
    ]);
    // what was seen last says nothing about a shelf that is there
    expect(renderToStaticMarkup(createElement(ShelfLoading))).toMatch(/class="[^"]*skHang/);
    expect(view([BOOK], null)).not.toMatch(/skHang/);
  });
  it("on a phone the limits block keeps the maker's two lines, a member's one, and nothing for a guest (the public shelf has no limits line)", () => {
    const sheet = readFileSync(new URL("./shelf.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const small = sheet.slice(sheet.indexOf("@media (max-width: 820px)"));
    expect(small).toMatch(/\.head \.limitsSk\s*\{[^}]*height:\s*46\.4px/);
    expect(small).toMatch(/:global\(html\[data-view="member"\]\)\s*\.limitsSk\s*\{[^}]*height:\s*23\.2px/);
    expect(sheet).toMatch(/:global\(html\[data-view="guest"\]\)\s*\.limitsSk\s*\{[^}]*display:\s*none/);
  });
});

describe("the shelf while it loads shows no maker control", () => {
  it("has no link to /upload and no Add a book: it holds space only, until /auth/me says maker", () => {
    const html = unescape(renderToStaticMarkup(createElement(ShelfLoading)));
    expect(html).not.toContain('href="/upload"');
    expect(html).not.toContain("Add a book");
    // the lamp is the one control the loading shelf has (it is the theme switch, not a maker control)
    const rest = html.replace(/<button type="button" data-lamp="".*?<\/button>/, "");
    expect(rest).not.toMatch(/<(a|button|input)\b/);
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain('data-reserve="add"');
  });
  it("shows no heading words before /auth/me has answered: no My shelf, no h1, the heading's space is held aria-hidden", () => {
    const html = unescape(renderToStaticMarkup(createElement(ShelfLoading)));
    expect(html).not.toContain("My shelf");
    expect(html).not.toMatch(/<h1\b/);
    expect(html).toMatch(/<(div|span)[^>]*aria-hidden="true"[^>]*data-reserve="title"[^>]*>/);
  });
  it("once ready, the heading is shelfLabel(canMake): My shelf for the maker, Shelf for anyone else", () => {
    expect(view([BOOK], null)).toContain(">My shelf</h1>");
    const other = renderToStaticMarkup(createElement(ShelfView, { books: [BOOK], error: null, onRetry: () => undefined, onPick: () => undefined, canAdd: false }));
    expect(other).toContain(">Shelf</h1>");
    expect(other).not.toContain("My shelf");
  });
  it("a member's own books are on My shelf, also while making is closed: then without Add a book, which they could not use", () => {
    const own = renderToStaticMarkup(createElement(ShelfView, { books: [BOOK], error: null, onRetry: () => undefined, onPick: () => undefined, canAdd: false, own: true }));
    expect(own).toContain(">My shelf</h1>");
    expect(own).not.toContain("Add a book");
    expect(own).not.toContain('href="/upload"');
  });
  it("the ready maker still has the Add a book link, and the ready guest still has none", () => {
    expect(view([BOOK], null)).toContain('href="/upload"');
    const guest = renderToStaticMarkup(createElement(ShelfView, { books: [BOOK], error: null, onRetry: () => undefined, onPick: () => undefined, canAdd: false }));
    expect(guest).not.toContain('href="/upload"');
  });
});

/**
 * Where React keeps the lamp: the element types and their places (the child slots React matches by) from what a shelf state
 * renders down to the lamp. A component with no hooks is opened (called) to see what it renders; one with hooks cannot be called
 * here and ends the walk with no path. Two states with the same path keep the same lamp element when one replaces the other.
 */
function lampPath(node: unknown, slot = "0"): string[] | null {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const path = lampPath(node[i], `${slot}.${i}`);
      if (path) return path;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<{ children?: ReactNode }>;
  const type = el.type as unknown;
  const here = `${typeof type === "string" ? type : typeof type === "function" ? type.name : String(type)}@${slot}`;
  if (type === NightLamp) return [here];
  let inner: unknown;
  if (typeof type === "function") {
    try {
      inner = (type as (props: unknown) => unknown)(el.props);
    } catch {
      return null;
    }
  } else inner = el.props.children;
  const path = lampPath(inner);
  return path ? [here, ...path] : null;
}

describe("the line that counts both rows never moves what is under it", () => {
  const sheet = readFileSync(new URL("./shelf.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  it("it, its skeleton and its empty place have one height at every width where something is under it: the second count can come later", () => {
    expect(sheet).toMatch(/\.intro,\s*\.introSk\s*\{[^}]*min-height:\s*78\.3px/);
    expect(sheet).toMatch(/@media \(min-width: 821px\) and \(max-width: 1280px\) \{[^@]*\.head \.intro,\s*\.head \.introSk,\s*\.head \.introRoom\s*\{[^}]*min-height:\s*52\.2px/);
  });
});

describe("the lamp is one element from the loading shelf to the books (it keeps focus; the skeleton holds no control of its own)", () => {
  const noop = () => undefined;
  const states: [string, ReactNode][] = [
    ["the maker's books", ShelfView({ books: [BOOK], error: null, onRetry: noop, onPick: noop })],
    ["the maker's books, one picked up", ShelfView({ books: [BOOK], error: null, onRetry: noop, onPick: noop, pickedId: "a" })],
    ["the maker's books under a failed poll", ShelfView({ books: [BOOK], error: { message: SHELF_LOAD_ERROR, offline: false }, onRetry: noop, onPick: noop })],
    ["the maker's shelf that could not load", ShelfView({ books: null, error: { message: SHELF_LOAD_ERROR, offline: false }, onRetry: noop, onPick: noop })],
    ["the maker's shelf offline", ShelfView({ books: null, error: { message: SHELF_LOAD_ERROR, offline: true }, onRetry: noop, onPick: noop })],
    ["a shelf with no Add a book", ShelfView({ books: [BOOK], error: null, onRetry: noop, onPick: noop, canAdd: false })],
    ["the public shelf", PublicShelf({ books: [BOOK], error: null, onRetry: noop, onPick: noop })],
    ["both rows", ShelfView({ books: [BOOK], error: null, onRetry: noop, onPick: noop, saved: createElement("p") })],
    ["the second row alone", ShelfView({ books: [], error: null, canAdd: false, own: true, onRetry: noop, onPick: noop, saved: createElement("p") })],
    ["the empty public shelf", PublicShelf({ books: [], error: null, onRetry: noop, onPick: noop })],
    ["the public shelf that could not load", PublicShelf({ books: null, error: { message: SHELF_LOAD_ERROR, offline: false }, onRetry: noop, onPick: noop })],
    ["the public shelf offline", PublicShelf({ books: null, error: { message: SHELF_LOAD_ERROR, offline: true }, onRetry: noop, onPick: noop })],
  ];
  it("every state keeps the lamp at the place the loading shelf has it, so React keeps the same element", () => {
    const loading = lampPath(ShelfLoading());
    expect(loading).not.toBeNull();
    for (const [name, state] of states) expect({ name, path: lampPath(state) }).toEqual({ name, path: loading });
  });
  it("the shelf screen draws every state through that one frame (a state of its own type would remount the stand and its lamp)", () => {
    const src = readFileSync(new URL("./ShelfScreen.tsx", import.meta.url), "utf8");
    const screen = src.slice(src.indexOf("export function ShelfScreen("), src.indexOf("\n}\n", src.indexOf("export function ShelfScreen(")));
    expect(screen).toContain("<ShelfFrame ");
    expect(screen).not.toMatch(/<(ShelfLoading|ShelfView|PublicShelf)\b/);
  });
});

describe("the shelf when nobody can say who is signed in (GET /auth/me failed)", () => {
  const ME: MeState = { status: "offline", user: null, signup: "owner", google: false, canMake: false, making: "owner", canDelete: false, refresh: async () => {} };
  const html = unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: ME }, createElement(ShelfScreen))));
  it("shows the offline line and one Try again, and does not go on loading", () => {
    expect(html).toContain("Can't reach PanelSummary. Try again in a minute.");
    expect(html.match(/>Try again</g)).toHaveLength(1);
    expect(html).not.toContain('aria-busy="true"');
    expect(html).not.toContain("Loading your shelf");
  });
  it("keeps the page: its heading and the stand, with nothing that makes and nothing that says whose it is", () => {
    expect(html).toMatch(/<h1[^>]*>Shelf<\/h1>/);
    expect(html.match(/data-stand=/g)).toHaveLength(1);
    expect(html).not.toContain("Add a book");
    expect(html).not.toContain("My shelf");
    expect(html).not.toContain("Made by you");
  });
});
