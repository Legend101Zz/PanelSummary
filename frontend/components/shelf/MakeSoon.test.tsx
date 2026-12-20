import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VISITOR, shelfButton } from "@/lib/words";
import { MakeSoon } from "./MakeSoon";

describe("MakeSoon", () => {
  const html = renderToStaticMarkup(createElement(MakeSoon));

  it("has the title and the way back to the shelf", () => {
    expect(html).toContain(`>${VISITOR.soon}</h1>`);
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>(?:(?!<\/a>).)*Go to the shelf/);
  });

  it("is an empty state: a burst behind the title, then the title, the line and the button", () => {
    expect(html).toMatch(/<span aria-hidden="true"[^>]*style="[^"]*width:\d+px;height:\d+px/);
    expect(html).toContain(`>${VISITOR.soonLine}</p>`);
    expect(VISITOR.soonLine).toBe("Until then, read the public manga on the shelf.");
    const at = (needle: string) => html.indexOf(needle);
    expect(at('style="')).toBeLessThan(at("<h1"));
    expect(at("<h1")).toBeLessThan(at(VISITOR.soonLine));
    expect(at(VISITOR.soonLine)).toBeLessThan(at("Go to the shelf"));
  });

  it("never says my shelf: nobody who sees this page can make manga", () => {
    expect(html).not.toMatch(/my shelf/i);
    expect(html).toContain(shelfButton(false));
  });

  it("is one landmark, one heading, and nothing to upload", () => {
    expect(html.match(/<main\b/g)).toHaveLength(1);
    expect(html.match(/<h[1-6]\b/g)).toHaveLength(1);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
  });
});
