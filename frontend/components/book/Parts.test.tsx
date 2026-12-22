import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookParts } from "@/lib/api";
import { CONTINUE_ESTIMATE_HOLD } from "@/lib/words";
import { ContinueNext } from "./Parts";

const PARTS = {
  parts: [],
  remaining: [{ id: "s5", title: "The Remarkable Rocket", page_start: 60, page_end: 72, word_count: 4200 }],
  can_continue: true,
  continue_from: "e1",
} as unknown as BookParts;
const render = () => renderToStaticMarkup(createElement(ContinueNext, { bookId: "b1", parts: PARTS, pending: false, refusal: null, narrow: false, onContinue: () => {} }));

describe("ContinueNext holds the place of its estimate line while the estimate loads", () => {
  it("a hold line in the card, aria-hidden and hidden from sight, with a typical estimate's words so it wraps as the real line does", () => {
    const html = render();
    const hold = /<p[^>]*data-reserve="continue-estimate"[^>]*>([^<]*)<\/p>/.exec(html);
    expect(hold, "a reserve line is drawn above the button").not.toBeNull();
    expect(hold![0]).toContain('aria-hidden="true"');
    expect(hold![1]).toBe(CONTINUE_ESTIMATE_HOLD);
    expect(html.indexOf("continue-estimate")).toBeLessThan(html.indexOf("<button"));
    const css = readFileSync(new URL("./Parts.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.estimateHold \{[^}]*visibility: hidden/);
  });
  it("the hold has the shape of the real line: 'This part: about ..., ready in ... Estimates, not a bill.'", () => {
    expect(CONTINUE_ESTIMATE_HOLD).toMatch(/^This part: about .*\$.*ready in .*Estimates, not a bill\.$/);
  });
  it("there is still exactly one Continue button", () => {
    expect(render().match(/<button/g)).toHaveLength(1);
  });
});
