import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import GroupLoading from "@/app/(app)/loading";
import BookLoading from "@/app/(app)/books/[id]/loading";
import { Skeleton } from "@/components/ui";

const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;
const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("the loading view of the app group (upload, settings, welcome, ...)", () => {
  const out = renderToStaticMarkup(createElement(GroupLoading));

  it("is neutral: no page title, no link, no button", () => {
    expect(out).not.toContain("My shelf");
    expect(count(out, /<h[1-6][ >]/g)).toBe(0);
    expect(count(out, /<a[ >]/g)).toBe(0);
    expect(count(out, /<button[ >]/g)).toBe(0);
  });

  it("has one status with words, and busy main", () => {
    expect(count(out, /role="status"/g)).toBe(1);
    expect(out).toMatch(/<p[^>]*role="status"[^>]*>Loading<\/p>/);
    expect(out).toMatch(/<main id="main"[^>]*aria-busy="true"/);
  });

  it("does not pull the shelf into the routes of the group", () => {
    const src = source("app/(app)/loading.tsx");
    expect(src).not.toMatch(/components\/shelf/);
    expect(src).not.toMatch(/ShelfScreen/);
  });
});

describe("the other loading views", () => {
  it("the book page keeps its book skeleton: one status, no link, no button", () => {
    const out = renderToStaticMarkup(createElement(BookLoading));
    expect(count(out, /role="status"/g)).toBe(1);
    expect(out).toContain("Loading the book");
    expect(count(out, /<a[ >]/g)).toBe(0);
    expect(count(out, /<button[ >]/g)).toBe(0);
  });

  it("the shelf has its own loading view, on its own route only", () => {
    const src = source("app/(app)/(shelf)/loading.tsx");
    expect(src).toMatch(/ShelfLoading/);
  });

  it("every skeleton block is hidden from assistive technology and holds no words", () => {
    const out = renderToStaticMarkup(createElement(Skeleton, { shape: "line", width: 100 }));
    expect(out).toMatch(/^<span[^>]*aria-hidden="true"/);
    expect(out.replace(/<[^>]+>/g, "")).toBe("");
  });
});
