import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
// "./FinView", not "./Fin": on a case-insensitive disk "./Fin" is fin.ts
import { MeContext, type MeState } from "@/lib/me";
import { Fin } from "./FinView";

const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "owner", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });
const USER = { id: "u1" } as unknown as MeState["user"];
const MAKER = ME({ canMake: true, user: USER });
const render = (pages = 18, missing = 0, madeBy: { mine: boolean; owner_handle: string | null } = { mine: true, owner_handle: "sample_owner" }, me: MeState = MAKER, save: ReactNode = createElement("button", null, "Save")) =>
  renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(Fin, { title: "Four Tales", pages, missing, lastPageSvg: null, bookHref: "/books/abc", nextHref: "/feed?book=abc&after=1", feedHref: "/feed?book=abc", save, madeBy })));
const WRITER = { mine: false, owner_handle: "writer" };

const BOOK_ICON = "M3 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H3z"; // the open book of the kit
const SHELF_ICON = "M5 4v15M10 4v15M14.5 5l4 14M3 20h18";

describe("Fin", () => {
  it("shows FIN as a heading, the line and the count in words", () => {
    const out = render();
    expect(out).toMatch(/<h1[^>]*>FIN<\/h1>/);
    expect(out).toContain("Four Tales · 18 pages · made by you");
    expect(out).toContain("You read all 18 pages.");
  });
  it("says who made it: you for your own manga, @handle for someone else's", () => {
    expect(render()).toContain("made by you");
    const other = render(18, 0, { mine: false, owner_handle: "sample_owner" });
    expect(other).toContain("Four Tales · 18 pages · made by @sample_owner");
    expect(other).not.toContain("made by you");
  });
  it("says page for a one-page manga", () => {
    expect(render(1)).toContain("You read the one page.");
  });
  it("says 1 drawn page and 1 page is missing for a one-page drawing of a longer plan", () => {
    expect(render(1, 1)).toContain("You read the 1 drawn page. 1 page is missing.");
  });
  it("counts the drawn pages when some are missing, without the words of a failed page", () => {
    const out = render(6, 2);
    expect(out).toContain("Four Tales · 6 pages · made by you");
    expect(out).toContain("You read the 6 drawn pages. 2 pages are missing.");
    expect(out).not.toContain("could not be drawn");
  });
  it("has one link to the book page, named Book page, and a quiet My shelf link", () => {
    const out = render();
    const links = [...out.matchAll(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => [m[1], m[2].replace(/<[^>]*>/g, "")]);
    expect(links.filter(([, t]) => t === "Book page")).toEqual([["/books/abc", "Book page"]]);
    expect(links.filter(([, t]) => t === "My shelf")).toEqual([["/shelf", "My shelf"]]);
  });
  it("says My shelf to its maker while they can't make manga, and only Shelf while we do not know who this is", () => {
    expect(render(18, 0, undefined, ME({ user: USER }))).toContain("My shelf");
    for (const me of [ME({}), ME({ status: "loading", canMake: true, user: USER })]) {
      const out = render(18, 0, undefined, me);
      const links = [...out.matchAll(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => [m[1], m[2].replace(/<[^>]*>/g, "")]);
      expect(links.filter(([, t]) => t === "Shelf")).toEqual([["/shelf", "Shelf"]]);
      expect(out).not.toContain("My shelf");
    }
  });
  it("puts the open-book icon on Book page and the shelf icon on My shelf", () => {
    const out = render();
    const link = (name: string) => out.match(new RegExp(`<a [^>]*>(?:(?!</a>).)*${name}`))?.[0] ?? "";
    expect(link("Book page")).toContain(BOOK_ICON);
    expect(link("My shelf")).toContain(SHELF_ICON);
  });
  it("on somebody else's manga goes on: Next manga, the one orange control, Save beside it, and the quiet way back to its place in the feed", () => {
    const out = render(18, 0, WRITER);
    const links = [...out.matchAll(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => [m[1], m[2].replace(/<[^>]*>/g, ""), /primary/.test(m[0])]);
    expect(links).toEqual([["/feed?book=abc&amp;after=1", "Next manga", true], ["/feed?book=abc", "Back to the feed", false]]);
    expect(out).toContain("</a><button>Save</button>");
    expect(render(18, 0, WRITER, MAKER, null)).toContain("Next manga");
    for (const me of [ME({}), ME({ status: "loading" }), ME({ status: "offline" })]) expect(render(18, 0, WRITER, me)).toContain("Back to the feed");
    expect(out.replace(/<[^>]*>/g, " ")).not.toMatch(/shelf/i);
  });
  it("while nobody has told whose manga it is, the book page is the way on", () => {
    const out = renderToStaticMarkup(createElement(Fin, { title: "Four Tales", pages: 2, missing: 0, lastPageSvg: null, bookHref: "/books/abc", nextHref: "/feed?book=abc&after=1", feedHref: "/feed?book=abc", save: createElement("button", null, "Save") }));
    expect(out).toContain("Book page");
    expect(out).not.toMatch(/Next manga|Save/);
  });
  it("on the maker's own manga has no paid control, no Share, Save or Next manga", () => {
    const out = render();
    for (const w of ["Share", "Save", "Next manga", "Retry", "Resume", "Draw"]) expect(out).not.toContain(w);
    expect(out).not.toContain("<button");
  });
  it("hides the speed-line burst from assistive technology", () => {
    const burst = render().match(/<span[^>]*style="[^"]*width:900px[^"]*"[^>]*>/)?.[0] ?? "";
    expect(burst).toContain('aria-hidden="true"');
  });
});
