import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Badge } from "./Badge";
import { PauseIcon } from "./icons";

describe("Badge", () => {
  it("is one span with the word", () => {
    const out = renderToStaticMarkup(createElement(Badge, { tone: "sun", children: "Stopped" }));
    expect(out.match(/<span/g)?.length).toBe(1);
    expect(out).toMatch(/^<span[^>]*>Stopped<\/span>$/);
  });
  it("puts the icon before the word, still one span", () => {
    const out = renderToStaticMarkup(createElement(Badge, { tone: "sun", icon: createElement(PauseIcon), children: "Stopped" }));
    expect(out.match(/<span/g)?.length).toBe(1);
    expect(out.indexOf("<svg")).toBeLessThan(out.indexOf("Stopped"));
  });
  it("gives every tone its own class", () => {
    const tones = ["plain", "sky", "sun", "warn", "ink"] as const;
    const classes = tones.map((tone) => renderToStaticMarkup(createElement(Badge, { tone, children: "x" })).match(/class="([^"]*)"/)?.[1]);
    expect(new Set(classes).size).toBe(tones.length);
  });
});
