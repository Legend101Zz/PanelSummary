import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChapterLabel } from "./ChapterLabel";

describe("ChapterLabel", () => {
  it("is an h2 with the title, and the number in its own span beside it", () => {
    const out = renderToStaticMarkup(createElement(ChapterLabel, { number: "01", children: "Made by you" }));
    const h2 = out.match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
    expect(h2).not.toBeNull();
    expect(h2?.[1]).toBe("Made by you");
    expect(out).toMatch(/<span[^>]*>01<\/span>/);
    expect(h2?.[1]).not.toContain("01");
  });
  it("can be an h3 and has no number span without a number", () => {
    const out = renderToStaticMarkup(createElement(ChapterLabel, { as: "h3", size: 18, children: "Pages" }));
    expect(out).toMatch(/<h3[^>]*>Pages<\/h3>/);
    expect(out).not.toContain("<h2");
    expect(out).toContain("font-size:18px");
  });
  it("can be a plain paragraph (not a heading), with the same title class", () => {
    const out = renderToStaticMarkup(createElement(ChapterLabel, { as: "p", number: "01", children: "New volume" }));
    expect(out).toMatch(/<p[^>]*>New volume<\/p>/);
    expect(out).not.toMatch(/<h[1-6]/);
  });
  it("hides the sky slash from assistive technology", () => {
    const out = renderToStaticMarkup(createElement(ChapterLabel, { number: "05", children: "Model and key" }));
    expect(out).toMatch(/aria-hidden="true"/);
  });
});
