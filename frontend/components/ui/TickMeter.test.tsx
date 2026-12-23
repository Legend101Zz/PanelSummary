import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TickMeter } from "@/components/ui";

const draw = (left: number, limit: number) => renderToStaticMarkup(createElement(TickMeter, { left, limit }));
const ticks = (html: string) => [...html.matchAll(/<span[^>]*data-tick="(left|used)"/g)].map((m) => m[1]);
const text = (html: string) => html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

describe("TickMeter", () => {
  it("is one picture with its words: 6 of 10 free pages left", () => {
    const html = draw(6, 10);
    expect(html.match(/role="img"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="6 of 10 free pages left"');
    expect(text(html)).toBe("Free pages: 6 of 10 left");
    // the visible words say the same as the picture's name: they are read once
    expect(html).toMatch(/<p[^>]*aria-hidden="true"[^>]*>/);
  });
  it("draws one tick for each page: the pages left first, then the used ones", () => {
    expect(ticks(draw(6, 10))).toEqual([...Array(6).fill("left"), ...Array(4).fill("used")]);
    expect(ticks(draw(0, 10))).toEqual(Array(10).fill("used"));
  });
  it("never draws or says a number that cannot be", () => {
    expect(draw(-1, 10)).toContain('aria-label="0 of 10 free pages left"');
    expect(draw(12, 10)).toContain('aria-label="10 of 10 free pages left"');
  });
  it("has the values of the frame: ticks of 14 px with a 2 px line and gaps of 4 px; a used one is dashed and clear", () => {
    const css = readFileSync(new URL("./TickMeter.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.ticks \{[^}]*gap: 4px/);
    expect(css).toMatch(/\.tick \{[^}]*flex: 1[^}]*height: 14px/);
    expect(css).toMatch(/\.tick \{[^}]*border: 2px solid var\(--app-line\)/);
    expect(css).toMatch(/\.left \{[^}]*background: var\(--app-ink\)/);
    expect(css).toMatch(/\.used \{[^}]*border-style: dashed/);
  });
});
