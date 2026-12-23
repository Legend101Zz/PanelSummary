import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail } from "@/lib/api";
import { readFileSync } from "node:fs";
import { LOADING, WHOLE_BLOCKED_SOFT } from "@/lib/words";
import { EstimateCard, UnreadableCard } from "./EstimateCard";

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

import { ESTIMATE_HOLD_BASIS, ESTIMATE_HOLD_LINES, ESTIMATE_PICK, estimateRows } from "@/lib/words";

/** The html of the element that starts at `start` (an opening tag), to its balanced closing tag. */
function balanced(html: string, start: number): string {
  const tag = /^<(\w+)/.exec(html.slice(start))![1];
  const re = new RegExp(`<(/?)${tag}\\b`, "g");
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, html.indexOf(">", m.index) + 1);
  }
  return html.slice(start);
}
/** Everything inside the estimate box, whole (not to the first closing tag). */
const slotOf = (html: string) => balanced(html, html.lastIndexOf("<div", html.indexOf('data-slot="estimate"')));
/** The same with every [data-reserve] element taken out. */
function withoutReserve(html: string): string {
  let out = html;
  for (let i = out.indexOf("data-reserve"); i >= 0; i = out.indexOf("data-reserve")) {
    const start = out.lastIndexOf("<", i);
    out = out.slice(0, start) + out.slice(start + balanced(out, start).length);
  }
  return out;
}

describe("the estimate box of the chooser is always there (Task 10)", () => {
  const open = (extra: object) => renderToStaticMarkup(createElement(EstimateCard, { ...props(true), scope: undefined, wholeBlocked: false, ...extra } as never));
  it("the chooser open with nothing picked keeps the estimate box and says what to do", () => {
    const html = open({});
    expect(ESTIMATE_PICK).toBe("Pick a section");
    expect(html).toContain('data-slot="estimate"');
    expect(html).toContain("Pick a section");
    expect(html.indexOf('data-slot="estimate"')).toBeLessThan(html.indexOf("Generate manga"));
  });
  it("there is one estimate box; what is left in it once the invisible copy is taken out has no price and nothing to press", () => {
    const html = open({});
    expect(html.match(/data-slot="estimate"/g)).toHaveLength(1);
    const slot = slotOf(html);
    expect(slot).toContain("Pick a section");
    const visible = withoutReserve(slot);
    expect(visible).not.toContain("data-reserve");
    expect(visible).not.toMatch(/<(a|button|input|select|textarea)\b/);
    expect(visible.replace(/<[^>]*>/g, " ")).not.toMatch(/[$\d]/); // the words only: no number, no price
  });
  it("the invisible copy is hidden from people, holds the box open, and is the only reserve in the chooser, loading or not", () => {
    for (const extra of [{}, { scope: { section_ids: ["s1"] } }, { scope: { section_ids: ["s1"] }, preflight: null }]) {
      const html = open(extra);
      expect(html.match(/data-reserve="estimate"/g)).toHaveLength(1);
      expect(slotOf(html)).toMatch(/class="[^"]*ghost[^"]*" aria-hidden="true" data-reserve="estimate"/);
    }
  });
  it("the invisible copy takes its words from lib/words.ts and its labels from the real rows", () => {
    const real = estimateRows({ pages: "1", firstPage: "2", total: "3", cost: "4" }, true).map((r) => r.label);
    const copy = estimateRows(ESTIMATE_HOLD_LINES, true).map((r) => r.label);
    expect(copy).toEqual(real);
    const ghost = /data-reserve="estimate">([\s\S]*)$/.exec(slotOf(open({})))![1];
    for (const label of real) expect(ghost).toContain(label);
    expect(ghost).toContain(ESTIMATE_HOLD_BASIS);
  });
  it("range mode with an empty box has the box and no Pick a section", () => {
    const html = open({ mode: "range" });
    expect(html).toContain('data-slot="estimate"');
    expect(html).not.toContain("Pick a section");
  });
  it("sections mode says it, whole book does not (it has an estimate or is loading)", () => {
    expect(open({ mode: "sections" })).toContain("Pick a section");
    expect(open({ mode: "whole", scope: null })).not.toContain("Pick a section");
  });
  it("a choice with its estimate still loading holds the box with the loading rows, not the pick words", () => {
    const html = open({ scope: { section_ids: ["s1"] } });
    expect(html).toContain('data-slot="estimate"');
    expect(html).not.toContain("Pick a section");
    expect(html).toContain("estimateHold");
  });
  it("a failed estimate keeps today's words inside the box", () => {
    const html = open({ scope: { section_ids: ["s1"] }, preflight: null });
    expect(html).toContain('data-slot="estimate"');
    expect(html).toContain("There is no estimate for this book");
  });
  it("the box is not drawn before the chooser as a second reserve: before the chooser it is the one hold", () => {
    const html = renderToStaticMarkup(createElement(EstimateCard, props(false)));
    expect(html.match(/data-slot="estimate"/g)).toHaveLength(1);
    expect(html.match(/data-reserve="estimate"/g)).toHaveLength(1);
  });
  it("the block under it (Generate manga, Keep private) is one block that slides, and the line that appears is revealed", () => {
    const html = open({ scope: { section_ids: ["s1"] }, preflight: undefined });
    expect(html).toContain('data-slide="below"');
    expect(html.indexOf('data-slide="below"')).toBeLessThan(html.indexOf("Generate manga"));
    expect(html.indexOf('data-slide="below"')).toBeLessThan(html.indexOf("data-kp"));
    expect(html.indexOf("Draws ")).toBeLessThan(html.indexOf('data-slide="below"'));
    expect(html.match(/Generate manga/g)).toHaveLength(1);
  });
  it("the css: the box holds the height of a filled estimate, the slide moves by transform only, the reveal is clip-path in 200 ms, none of it under reduced motion", () => {
    const css = readFileSync(new URL("./Book.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.estimateSlotHeld \{[^}]*display: grid/);
    expect(css).toMatch(/\.estimateSlotHeld > \.ghost \{[^}]*visibility: hidden/);
    expect(css).toMatch(/@keyframes reveal \{[\s\S]*?clip-path: inset\(0 0 100% 0\)[\s\S]*?clip-path: inset\(0\)/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{[^@]*\.reveal \{[^}]*animation: reveal 200ms/);
  });
});

describe("the words of a book over the limit before a choice", () => {
  it("come from lib/words.ts: what still works, with the two links", () => {
    const html = renderToStaticMarkup(createElement(EstimateCard, { ...props(true), scope: null, wholeBlocked: true }));
    const soft = /<p class="[^"]*soft[^"]*">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "";
    expect(soft.replace(/<[^>]+>/g, "")).toBe(`${WHOLE_BLOCKED_SOFT.lead}${WHOLE_BLOCKED_SOFT.add}${WHOLE_BLOCKED_SOFT.or}${WHOLE_BLOCKED_SOFT.shelf}${WHOLE_BLOCKED_SOFT.end}`);
    expect(soft.replace(/<[^>]+>/g, "")).toBe("You can still read the PDF here. Add a shorter book or go back to My shelf.");
    const links = [...soft.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => [m[1], m[2].replace(/<[^>]+>/g, "")]);
    expect(links).toEqual([["/upload", WHOLE_BLOCKED_SOFT.add], ["/shelf", WHOLE_BLOCKED_SOFT.shelf]]);
  });
  it("the loading line of a view that names nothing more is one word kept in lib/words.ts", () => {
    expect(LOADING).toBe("Loading");
  });
});

describe("the card of a PDF that could not be read", () => {
  const card = (error: string | null) => renderToStaticMarkup(createElement(UnreadableCard, { book: { ...BOOK, status: "failed", error } })).replace(/&#x27;/g, "'");
  const ADVICE = "run this one through a text recognition (OCR) tool first.";
  it("says the server's own reason, with no advice about text for a locked, damaged, heavy or long PDF", () => {
    for (const reason of [
      "This PDF is locked with a password. Upload one without a password.",
      "We could not read this PDF. It may be damaged.",
      "This PDF is too heavy to read. Try a smaller or simpler one.",
      "This PDF has too many pages. We can read up to 3,000.",
      "We could not read this PDF right now. Upload it again in a few minutes.",
    ]) {
      const h = card(reason);
      expect(h).toContain(`<p>${reason}</p>`);
      expect(h).not.toContain("OCR");
      expect(h).toContain("Choose another PDF");
    }
  });
  it("gives the text recognition advice for a PDF with no text", () => {
    for (const reason of ["The PDF has no extractable text.", "The PDF has no extractable body text."]) {
      const h = card(reason);
      expect(h).toContain(`<p>${reason}</p>`);
      expect(h).toContain(ADVICE);
    }
  });
  it("without a reason says only that it could not be read", () => {
    const h = card(null);
    expect(h).toContain("<p>This PDF could not be read.</p>");
    expect(h).not.toContain("OCR");
  });
});
