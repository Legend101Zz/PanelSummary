import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail } from "@/lib/api";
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
