import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SampleCard } from "./SampleCard";
import type { SampleMode, useSample } from "./useSample";

type Sample = ReturnType<typeof useSample>;
const sample = (mode: SampleMode, href: string | null = null, live = true): Sample =>
  ({ live, mode, opening: false, error: null, open: () => undefined, hrefFor: () => href }) as unknown as Sample;
const render = (s: Sample) => renderToStaticMarkup(createElement(SampleCard, { sample: s }));

describe("SampleCard", () => {
  it("the site owner's card is a button (the install is a click, as before)", () => {
    const html = render(sample("post"));
    expect(html).toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*Or read the sample first/);
    expect(html).not.toContain("<a ");
  });

  it("everyone else with an installed public copy gets a link to its reader, never a button that installs", () => {
    const html = render(sample("link", "/books/b1/read?edition=e1&page=1"));
    expect(html).toMatch(/<a\b[^>]*href="\/books\/b1\/read\?edition=e1&amp;page=1"[^>]*>(?:(?!<\/a>).)*Or read the sample first/);
    expect(html).not.toContain("<button");
  });

  it("with no public copy there is no sample card at all, and none while the preview is unknown", () => {
    expect(render(sample("none"))).toBe("");
    expect(render(sample("post", null, false))).toBe("");
  });
});
