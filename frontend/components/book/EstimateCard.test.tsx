import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail } from "@/lib/api";
import { readFileSync } from "node:fs";
import { EstimateCard } from "./EstimateCard";

const BOOK = { id: "b1", title: "Just So Stories", author: "Rudyard Kipling", sections: [], page_count: 88, word_count: 36130 } as unknown as BookDetail;
const KP = createElement("div", { "data-kp": "" }, "Keep private");
const GEN = createElement("button", { type: "button" }, "Generate manga");
const props = (chooserOpen: boolean) => ({
  book: BOOK,
  preflight: undefined,
  scope: null,
  limits: { max_pdf_pages: 75, max_source_words: 17500 },
  chooser: createElement("ul", { "data-chooser": "" }),
  totals: createElement("div", { "data-totals": "" }),
  toggle: createElement("span", { "data-toggle": "" }),
  button: GEN,
  refusal: null,
  wholeBlocked: true,
  chooserOpen,
  keepPrivate: KP,
});

describe("Keep private in the estimate card", () => {
  it("before: right under Generate manga (B3BookBefore)", () => {
    const html = renderToStaticMarkup(createElement(EstimateCard, props(false)));
    expect(html.indexOf("data-kp")).toBeGreaterThan(html.indexOf("Generate manga"));
  });
  it("choose: in the sticky right column, under Generate manga and after the section list (B3BookChoose)", () => {
    const html = renderToStaticMarkup(createElement(EstimateCard, props(true)));
    const right = html.slice(html.indexOf("chooseRight"));
    expect(html.indexOf("data-kp")).toBeGreaterThan(html.indexOf("Generate manga"));
    expect(html.indexOf("data-kp")).toBeGreaterThan(html.indexOf("chooseRight"));
    expect(right).toContain("data-kp");
    expect(html.indexOf("data-chooser")).toBeLessThan(html.indexOf("chooseRight"));
  });
  it("without the prop there is nothing", () => {
    const html = renderToStaticMarkup(createElement(EstimateCard, { ...props(true), keepPrivate: undefined }));
    expect(html).not.toContain("data-kp");
  });
});

describe("the estimate card holds its own height while the estimate loads", () => {
  const html = renderToStaticMarkup(createElement(EstimateCard, props(false)));
  it("draws a hold box (aria-hidden, a reserve, nothing in it to press) above Generate manga, which stays the only one and is not moved by the estimate's arrival", () => {
    const hold = /<div class="[^"]*estimateHold[^"]*"[^>]*>([\s\S]*?)<\/div>(?=<button)/.exec(html);
    expect(hold, "the hold box comes right before the Generate button").not.toBeNull();
    expect(hold![0]).toContain('aria-hidden="true"');
    expect(hold![0]).toContain('data-reserve="estimate"');
    expect(hold![1]).not.toMatch(/<(a|button|input|select|textarea)\b/);
    expect(html.match(/Generate manga/g)).toHaveLength(1);
    expect(html.indexOf("estimateHold")).toBeLessThan(html.indexOf("Generate manga"));
  });
  it("is gone once the estimate is answered, or known to be missing, so nothing is left blank", () => {
    const none = renderToStaticMarkup(createElement(EstimateCard, { ...props(false), preflight: null }));
    expect(none).not.toContain("estimateHold");
    expect(none).toContain("There is no estimate for this book");
  });
  it("is as tall as the estimate panel: 280 px, phone 256 px", () => {
    const css = readFileSync(new URL("./Book.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.estimateHold \{[^}]*min-height: 280px/);
    expect(css).toMatch(/@media \(max-width: 820px\) \{[^@]*\.estimateHold \{[^}]*min-height: 256px/);
    // the labels wrap on the narrowest phones: the hold is taller there, never shorter than the real panel
    expect(css).toMatch(/@media \(max-width: 365px\) \{[^@]*\.estimateHold \{[^}]*min-height: 278px/);
    expect(css).toMatch(/@media \(max-width: 352px\) \{[^@]*\.estimateHold \{[^}]*min-height: 301px/);
  });
});
