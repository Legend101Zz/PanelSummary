import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EditionDetail, EditionPage } from "@/lib/api";
import { PageState, wrongBook } from "./Reader";

function edition(status: string): EditionDetail {
  return { id: "8bd807c518ebcbba9dc61bee", book_id: "1299c0bd0f84fc7722eeb820", status, page_total: 4, pages: [], provider_stop: null } as unknown as EditionDetail;
}

function page(status: "failed" | "pending"): EditionPage {
  return { page_number: 2, status, error: status === "failed" ? { message: "x" } : null } as unknown as EditionPage;
}

const render = (canMake: boolean, ed: EditionDetail, pg: EditionPage) =>
  renderToStaticMarkup(
    createElement(PageState, {
      canMake,
      bookId: "1299c0bd0f84fc7722eeb820",
      pageNumber: 2,
      total: 4,
      edition: ed,
      page: pg,
      missing: false,
      retrying: false,
      retryError: null,
      onRetry: () => undefined,
    }),
  );

describe("PageState: drawing costs money, so Retry and Resume are the maker's only", () => {
  it("a failed page: the maker has Retry failed pages and could not be drawn", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"));
    expect(html).toContain("This page could not be drawn");
    expect(html).toContain("Retry failed pages");
  });

  it("a failed page: a visitor (guest or member) reads the same page and has no button", () => {
    const html = render(false, edition("completed_with_failures"), page("failed"));
    expect(html).toContain("This page could not be drawn");
    expect(html).not.toContain("Retry failed pages");
    expect(html).not.toContain("<button");
  });

  it("an undrawn page of a stopped edition: the maker has Resume drawing, a visitor has none", () => {
    const ed = edition("cancelled");
    expect(render(true, ed, page("pending"))).toContain("Resume drawing");
    const visitor = render(false, ed, page("pending"));
    expect(visitor).toContain("Drawing stopped before this page.");
    expect(visitor).not.toContain("Resume drawing");
    expect(visitor).not.toContain("<button");
  });
});

describe("PageState: a visitor's failed page says only what is true for a visitor (final review m-5)", () => {
  const failedPage = (message: string) => ({ page_number: 2, status: "failed", error: { message } }) as unknown as EditionPage;
  const many = (status: string): EditionDetail =>
    ({ ...edition(status), pages: [{ page_number: 2, status: "failed" }, { page_number: 3, status: "failed" }] }) as unknown as EditionDetail;

  it("shows the title, the count line and Back to the book, and nothing else", () => {
    for (const status of ["drawing", "completed_with_failures"]) {
      const html = render(false, many(status), failedPage("The page did not pass its checks."));
      expect(html).toContain("This page could not be drawn");
      expect(html).toContain("2 pages in this book could not be drawn.");
      expect(html).toContain("Back to the book");
      expect(html).not.toContain("No reason was recorded");
      expect(html).not.toContain("You can retry this page");
      expect(html).not.toContain("Drawing is starting again");
      expect(html).not.toContain("Technical detail");
      expect(html).not.toContain("The page did not pass its checks.");
    }
  });
  it("the maker still reads the reason and the way on", () => {
    const html = render(true, many("drawing"), failedPage("The page did not pass its checks."));
    expect(html).toContain("You can retry this page when it finishes.");
  });
});

describe("wrongBook: an edition of another book is not here (final review m-8)", () => {
  it("is true only when the edition names another book", () => {
    expect(wrongBook({ book_id: "b2" } as EditionDetail, "b1")).toBe(true);
    expect(wrongBook({ book_id: "b1" } as EditionDetail, "b1")).toBe(false);
  });
});
