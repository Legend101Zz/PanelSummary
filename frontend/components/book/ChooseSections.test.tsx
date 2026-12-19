import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, BookSection } from "@/lib/api";
import { ChoiceTotals, ChooseSections } from "./ChooseSections";
import type { Choice } from "./bookLogic";

const section = (id: string, words: number, start: number, end: number): BookSection =>
  ({ id, title: `Story ${id}`, page_start: start, page_end: end, word_count: words, level: 1 }) as unknown as BookSection;

const BOOK = {
  id: "b1",
  title: "Just So Stories",
  author: "Rudyard Kipling",
  status: "parsed",
  error: null,
  page_count: 88,
  word_count: 36130,
  section_count: 4,
  parser: "pymupdf",
  parse_job_id: null,
  created_at: "2026-12-18T00:00:00Z",
  sections: [section("a", 3210, 1, 10), section("b", 3940, 11, 20), section("c", 3580, 21, 30), section("d", 9000, 31, 60)],
} as unknown as BookDetail;

const LIMITS = { max_source_words: 17500, max_pdf_pages: 100 };
const pick = (...ids: string[]): Choice => ({ mode: "sections", sectionIds: ids, from: "", to: "" });
const render = (choice: Choice, compact = false) => renderToStaticMarkup(createElement(ChoiceTotals, { book: BOOK, choice, limits: LIMITS, compact }));

describe("ChoiceTotals (2b, the live total in the frame's words)", () => {
  it("inside the limit: the total, the sections chosen and the words left", () => {
    const html = render(pick("a", "b", "c"));
    expect(html).toContain("10,730 of 17,500 words");
    expect(html).toContain("3 sections chosen");
    expect(html).toContain("6,770 words left under the limit.");
  });
  it("over the limit: how far over and what to do", () => {
    const html = render(pick("a", "b", "c", "d"));
    expect(html).toContain("That is 2,230 words over the limit. Untick a section to go on.");
  });
  it("keeps the PDF pages meter (that limit is real too)", () => {
    expect(render(pick("a", "b", "c"))).toContain("PDF pages");
  });
  it("compact (the phone bar): the total and its meter, no words-left line and no PDF pages meter", () => {
    const html = render(pick("a", "b", "c"), true);
    expect(html).toContain("10,730 of 17,500 words");
    expect(html).toContain("3 sections chosen");
    expect(html).not.toContain("words left under the limit");
    expect(html).not.toContain("PDF pages");
  });
  it("compact, over the limit: one short line says by how much (the bar stays about 150 px)", () => {
    const html = render(pick("a", "b", "c", "d"), true);
    expect(html).toContain("2,230 words over the limit.");
    expect(html).not.toContain("That is");
  });
});

describe("one live region per change (PR C review)", () => {
  const chooser = (choice: Choice) => renderToStaticMarkup(createElement(ChooseSections, { book: BOOK, choice, onChange: () => {}, wholeBlocked: false }));
  it("range mode, a wrong range: the hint is not a second live region; the two fields point at it", () => {
    const html = chooser({ mode: "range", sectionIds: [], from: "40", to: "3" });
    expect(html).not.toMatch(/role="status"|aria-live/);
    const hint = /<p[^>]*id="([^"]+)"[^>]*>([^<]+)<\/p>/.exec(html);
    expect(hint).not.toBeNull();
    const ids = Array.from(html.matchAll(/<input[^>]*aria-describedby="([^"]+)"/g)).map((m) => m[1]);
    expect(ids).toEqual([hint![1], hint![1]]);
    // the live total is the one region that speaks for that change
    expect(render({ mode: "range", sectionIds: [], from: "40", to: "3" })).toContain('aria-live="polite"');
  });
  it("the words meter is bare (the head above says the words): no empty meter head", () => {
    for (const compact of [false, true]) {
      const html = render(pick("a", "b", "c"), compact);
      // the total is said once, in the head; the bare meter adds no head of its own
      expect(html.split("10,730 of 17,500 words").length - 1).toBe(1);
      expect(html).not.toMatch(/<span><\/span>/);
    }
  });
});
