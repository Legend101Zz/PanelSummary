import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
// "./FinView", not "./Fin": on a case-insensitive disk "./Fin" is fin.ts
import { Fin } from "./FinView";

const render = (pages = 18) => renderToStaticMarkup(createElement(Fin, { title: "Four Tales", pages, lastPageSvg: null, bookHref: "/books/abc" }));

describe("Fin", () => {
  it("shows FIN as a heading, the line and the count in words", () => {
    const out = render();
    expect(out).toMatch(/<h1[^>]*>FIN<\/h1>/);
    expect(out).toContain("Four Tales · 18 pages · made by you");
    expect(out).toContain("You read all 18 pages.");
  });
  it("says page for a one-page manga", () => {
    expect(render(1)).toContain("You read all 1 page.");
  });
  it("has one link to the book page, named Book page, and a quiet My shelf link", () => {
    const out = render();
    const links = [...out.matchAll(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map((m) => [m[1], m[2].replace(/<[^>]*>/g, "")]);
    expect(links.filter(([, t]) => t === "Book page")).toEqual([["/books/abc", "Book page"]]);
    expect(links.filter(([, t]) => t === "My shelf")).toEqual([["/", "My shelf"]]);
  });
  it("has no paid control, no Share, Save or Next manga", () => {
    const out = render();
    for (const w of ["Share", "Save", "Next manga", "Retry", "Resume", "Draw"]) expect(out).not.toContain(w);
    expect(out).not.toContain("<button");
  });
  it("is hidden-decoration safe: the burst and the SFX are aria-hidden", () => {
    const out = render();
    expect(out).toMatch(/aria-hidden="true"/);
  });
});
