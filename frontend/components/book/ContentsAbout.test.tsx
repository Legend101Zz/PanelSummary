import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail } from "@/lib/api";
import { Contents } from "./ContentsAbout";

const book = { sections: [{ id: "s1", title: "The Happy Prince", page_start: 3, page_end: 12, word_count: 3000 }] } as unknown as BookDetail;
const render = (canSeeSource: boolean) => renderToStaticMarkup(createElement(Contents, { bookId: "b1", book, edition: null, canSeeSource }));

describe("Contents: the PDF is named only to who may see it", () => {
  it("links the PDF pages when the person may, and says nothing of them when not", () => {
    expect(render(true)).toContain('href="/books/b1/source?page=3"');
    expect(render(false)).not.toContain("PDF");
  });

  // checked by tsc: a caller that forgets to say does not compile
  it("has no default for canSeeSource", () => {
    // @ts-expect-error canSeeSource is required
    const forgot = () => createElement(Contents, { bookId: "b1", book, edition: null });
    expect(forgot).toBeTypeOf("function");
  });
});
