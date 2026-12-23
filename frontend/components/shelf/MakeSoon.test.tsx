import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MeContext, type MeState } from "@/lib/me";
import { VISITOR } from "@/lib/words";
import { MakeSoon } from "./MakeSoon";

describe("MakeSoon", () => {
  const html = renderToStaticMarkup(createElement(MakeSoon));

  it("has the title and the way to the feed, where the public manga are", () => {
    expect(html).toContain(`>${VISITOR.soon}</h1>`);
    expect(html).toMatch(/<a[^>]*href="\/feed"[^>]*>(?:(?!<\/a>).)*Go to the feed/);
  });

  it("is an empty state: a burst behind the title, then the title, the line and the button", () => {
    expect(html).toMatch(/<span aria-hidden="true"[^>]*style="[^"]*width:\d+px;height:\d+px/);
    expect(html).toContain(`>${VISITOR.soonLine}</p>`);
    expect(VISITOR.soonLine).toBe("Until then, read the public manga in the feed.");
    const at = (needle: string) => html.indexOf(needle);
    expect(at('style="')).toBeLessThan(at("<h1"));
    expect(at("<h1")).toBeLessThan(at(VISITOR.soonLine));
    expect(at(VISITOR.soonLine)).toBeLessThan(at("Go to the feed"));
  });

  it("does not send to the shelf: a member's holds what they saved, and that may be nothing", () => {
    expect(html).not.toMatch(/shelf/i);
  });

  it("is one landmark, one heading, and nothing to upload", () => {
    expect(html.match(/<main\b/g)).toHaveLength(1);
    expect(html.match(/<h[1-6]\b/g)).toHaveLength(1);
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
  });

  it("says that making is closed when the server says so, and what there is until it opens", () => {
    const me = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {} } as MeState;
    const closed = renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(MakeSoon)));
    expect(closed).toContain(">Making new manga is closed right now.</h1>");
    expect(closed).toContain(">Until it opens, read the public manga.</p>");
    expect(closed).not.toContain("opens soon");
    expect(closed).toContain("Go to the feed");
  });
});
