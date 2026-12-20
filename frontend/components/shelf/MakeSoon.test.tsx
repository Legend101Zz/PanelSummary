import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VISITOR } from "@/lib/words";
import { MakeSoon } from "./MakeSoon";

describe("MakeSoon", () => {
  const html = renderToStaticMarkup(createElement(MakeSoon));

  it("has the title and the way back to the shelf", () => {
    expect(html).toContain(`>${VISITOR.soon}</h1>`);
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>(?:(?!<\/a>).)*Go to my shelf/);
  });

  it("is one landmark, one heading, and nothing to upload", () => {
    expect(html.match(/<main\b/g)).toHaveLength(1);
    expect(html.match(/<h[1-6]\b/g)).toHaveLength(1);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
  });
});
