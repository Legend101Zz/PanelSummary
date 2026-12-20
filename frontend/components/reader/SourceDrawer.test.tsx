import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EditionPage } from "@/lib/api";
import { SourceDrawer } from "./SourceDrawer";

const PAGE = {
  page_number: 3,
  section_id: "s1",
  status: "accepted",
  beat: "b",
  svg: "<svg/>",
  svg_hash: null,
  renderer_version: null,
  panels: [{ id: "p1", order: 0, polygon: [], bbox: { x: 0, y: 0, w: 10, h: 10 } }],
  texts: [{ panel: "p1", index: 0, kind: "speech", speaker: "c_prince", text: "I am here to listen.", fidelity: "quote" }],
  claims: ["c1"],
  claim_details: [{ id: "c1", text: "The prince hears the town.", source: [{ unit: "u1", page: 7 }] }],
  speakers: { c_prince: "The Happy Prince" },
  sources: [{ panel: "p1", source: [{ unit: "u1", page: 7 }, { unit: "u2", page: 9 }] }],
  error: null,
} as unknown as EditionPage;

const render = (canSeeSource: boolean) =>
  renderToStaticMarkup(
    createElement(SourceDrawer, { page: PAGE, pageNumber: 3, bookId: "abc", from: "/books/abc/read?edition=e1&page=3", activePanel: null, debug: false, canSeeSource, onClose: () => undefined }),
  );

describe("SourceDrawer: the PDF page links are for a person who may see the source", () => {
  it("the maker has a link for every PDF page, to the source viewer that comes back to the reader", () => {
    const html = render(true);
    expect(html.match(/PDF page \d+/g)).toEqual(["PDF page 7", "PDF page 7", "PDF page 9"]);
    expect(html).toContain('href="/books/abc/source?page=7&amp;from=');
    expect(html).toContain("where it comes from in the PDF");
  });
  it("anyone else has none of them, nor a link to the source, and the intro does not promise one", () => {
    const html = render(false);
    expect(html).not.toContain("PDF page");
    expect(html).not.toContain("/source");
    expect(html).not.toContain("in the PDF");
  });
  it("the quotes, the claim, the speaker and the marks stay for everyone", () => {
    for (const mine of [true, false]) {
      const html = render(mine);
      expect(html).toContain("I am here to listen.");
      expect(html).toContain("The prince hears the town.");
      expect(html).toContain("The Happy Prince");
      expect(html).toContain("Panel 1");
      expect(html).toContain("Sources");
    }
  });
});
