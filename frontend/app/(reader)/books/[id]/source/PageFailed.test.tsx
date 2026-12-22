import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { PageFailed, pageProblem } from "./PageFailed";

const html = (problem: ReturnType<typeof pageProblem>) =>
  renderToStaticMarkup(createElement(PageFailed, { problem, onRetry: () => undefined, back: "/books/b1", backLabel: "Back to the book" })).replace(/&#x27;/g, "'");

describe("pageProblem: why the server gave no picture", () => {
  it("422: its sentence, and trying again cannot help", () => {
    for (const s of ["This page is too heavy to show.", "This page can't be shown."]) expect(pageProblem(new ApiError(s, 422))).toEqual({ text: s, retry: false });
  });
  it("503: its sentence, and trying again can", () => {
    const s = "Too many pages are being drawn right now. Try again in a moment.";
    expect(pageProblem(new ApiError(s, 503))).toEqual({ text: s, retry: true });
  });
  it("everything else says nothing of its own", () => {
    for (const e of [new ApiError("The server answered 503", 503), new ApiError("The server answered 422", 422), new ApiError("Book not found", 404), new ApiError("offline", 0), new SyntaxError("<"), null]) {
      expect(pageProblem(e), String(e)).toBeNull();
    }
  });
});

describe("PageFailed", () => {
  it("422: the sentence and the link back, no Try again", () => {
    const h = html({ text: "This page is too heavy to show.", retry: false });
    expect(h).toContain("This page is too heavy to show.");
    expect(h).not.toContain("Try again");
    expect(h).not.toContain("<button");
    expect(h).toContain('href="/books/b1"');
  });
  it("503: the sentence, Try again and the link back", () => {
    const h = html({ text: "Too many pages are being drawn right now. Try again in a moment.", retry: true });
    expect(h).toContain("Too many pages are being drawn right now. Try again in a moment.");
    expect(h).toMatch(/<button[\s\S]*Try again/);
    expect(h).toContain('href="/books/b1"');
  });
  it("otherwise as before", () => {
    const h = html(null);
    expect(h).toContain("This page could not be shown.");
    expect(h).toContain("Try again, or go to another PDF page.");
    expect(h).toMatch(/<button[\s\S]*Try again/);
    expect(h).toContain('href="/books/b1"');
  });
});
