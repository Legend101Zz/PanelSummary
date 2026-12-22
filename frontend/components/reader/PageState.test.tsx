import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EditionDetail, EditionPage } from "@/lib/api";
import { START_NOTE_ID } from "@/components/book/startCheck";
import { PAID_AGAIN, START_LOADING, START_UNSURE } from "@/lib/words";
import { PageState, wrongBook } from "./Reader";

function edition(status: string): EditionDetail {
  return { id: "8bd807c518ebcbba9dc61bee", book_id: "1299c0bd0f84fc7722eeb820", status, page_total: 4, pages: [], provider_stop: null } as unknown as EditionDetail;
}

function page(status: "failed" | "pending"): EditionPage {
  return { page_number: 2, status, error: status === "failed" ? { message: "x" } : null } as unknown as EditionPage;
}

const render = (canMake: boolean, ed: EditionDetail, pg: EditionPage, retry: { retrying?: boolean; held?: boolean; note?: string | null; refusal?: string | null } = {}) =>
  renderToStaticMarkup(
    createElement(PageState, {
      canMake,
      bookId: "1299c0bd0f84fc7722eeb820",
      pageNumber: 2,
      total: 4,
      edition: ed,
      page: pg,
      missing: false,
      retrying: retry.retrying ?? false,
      retryHeld: retry.held ?? false,
      retryNote: retry.note ?? null,
      retryError: retry.refusal ?? null,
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

describe("PageState: Retry says nothing false about a paid run", () => {
  const failed = () => render(true, edition("completed_with_failures"), page("failed"), { held: true, note: START_UNSURE });

  it("while the reader does not know, Retry failed pages is off, and the words say why (the button points at them)", () => {
    const html = failed();
    expect(html).toContain("Retry failed pages");
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain(`id="${START_NOTE_ID}"`);
    expect(html).toContain(START_UNSURE);
    expect(html).toContain(`aria-describedby="${START_NOTE_ID}"`);
    expect(html).toContain("This page could not be drawn");
  });

  it("with no note and nothing held, Retry is on and there is no note", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"));
    expect(html).not.toMatch(/<button[^>]*disabled/);
    expect(html).not.toContain(START_NOTE_ID);
    expect(html).not.toContain("Could not start again");
  });

  it("a refusal shows the server's sentence as given, as an alert, and never the old 'Could not start again. <raw error>'", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"), { refusal: "Drawing could not be resumed. This edition has no failed pages. Try again in a moment." });
    expect(html).toContain("This edition has no failed pages.");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("Could not start again");
  });

  it("Resume drawing is held the same way", () => {
    const html = render(true, edition("cancelled"), page("pending"), { held: true, note: START_LOADING });
    expect(html).toContain("Resume drawing");
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain(START_LOADING);
  });

  it("a visitor gets no button and no note, even if a check were somehow held", () => {
    const html = render(false, edition("completed_with_failures"), page("failed"), { held: true, note: START_UNSURE });
    expect(html).not.toContain("<button");
    expect(html).not.toContain(START_UNSURE);
  });
});

describe("PageState: Retry and Resume take the book page's 400 ms guard, with the reader's own look", () => {
  it("Retry failed pages is the reader's own button (same classes), marked data-paid=\"wait\" until it has been still for 400 ms, and no line yet", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"));
    expect(html).toMatch(/<button type="button" class="btn btn-redpen"[^>]*data-paid="wait"[^>]*>Retry failed pages<\/button>/);
    expect(html.match(/<button /g)?.length).toBe(1);
    expect(html).not.toContain(PAID_AGAIN.retry);
  });

  it("Resume drawing too: the reader's own classes, data-paid=\"wait\", no line yet", () => {
    const html = render(true, edition("cancelled"), page("pending"));
    expect(html).toMatch(/<button type="button" class="btn"[^>]*data-paid="wait"[^>]*>Resume drawing<\/button>/);
    expect(html).not.toContain(PAID_AGAIN.resume);
  });

  it("held, it is still off and still points at the note", () => {
    const html = render(true, edition("completed_with_failures"), page("failed"), { held: true, note: START_UNSURE });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="start-note"|<button[^>]*aria-describedby="start-note"[^>]*disabled=""/);
  });
});
