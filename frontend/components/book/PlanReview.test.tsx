import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, EditionDetail } from "@/lib/api";
import { PlanReview } from "./PlanReview";

const BOOK = { id: "b1", title: "The Happy Prince and Other Tales", author: "Oscar Wilde", status: "parsed", sections: [] } as unknown as BookDetail;

function review(logline: string | null): EditionDetail {
  return {
    id: "e1",
    book_id: "b1",
    status: "awaiting_plan_review",
    page_total: 2,
    pages: [1, 2].map((n) => ({ page_number: n, section_id: "s1", status: "pending", attempts: 0, beat: `Beat ${n}`, error: null })),
    totals: { input_tokens: 0, output_tokens: 0, cost_usd: 0.04 },
    coverage: {},
    policy: { review_plan: true },
    book: { logline, cast: [], claims: [] },
    plan_omitted: [],
    has_plan: true,
    created_at: "2026-12-18T00:00:00Z",
  } as unknown as EditionDetail;
}

const render = (e: EditionDetail) =>
  renderToStaticMarkup(createElement(PlanReview, { book: BOOK, edition: e, pending: null, actionError: null, narrow: false, onApprove: () => {}, onStop: () => {} }));

describe("PlanReview", () => {
  it("shows the book's one-line story in the plan (the old page showed it before a run)", () => {
    const html = render(review("A statue and a swallow give the city all they have."));
    expect(html).toContain("The story in one line");
    expect(html).toContain("A statue and a swallow give the city all they have.");
  });
  it("leaves the block out when there is no logline", () => {
    expect(render(review(null))).not.toContain("The story in one line");
  });
  it("the headline is a heading", () => {
    expect(render(review(null))).toMatch(/<h2[^>]*>The plan is ready/);
  });
});
