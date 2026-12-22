import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FirstRun } from "./FirstRun";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

const render = (canMake: boolean) => renderToStaticMarkup(createElement(FirstRun, { status: null, onRefresh: () => undefined, canMake }));

describe("FirstRun: the orange making control is the maker's", () => {
  it("the maker has Make your own manga, once on the phone column and once on the stand", () => {
    const html = render(true);
    expect(html.match(/Make your own manga/g)).toHaveLength(2);
    expect(html).toContain('href="/upload"');
  });
  it("anyone else (a reader, or nobody known because the server did not answer) has no link to /upload at all", () => {
    const html = render(false);
    expect(html).not.toContain("Make your own manga");
    expect(html).not.toContain('href="/upload"');
  });
});
