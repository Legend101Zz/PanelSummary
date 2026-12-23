import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FreeState } from "@/lib/api";
import { ModelPanelView } from "./ModelPanel";

const FREE: FreeState = { limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: "2026-12-23T00:00:00Z" };
const draw = (state: FreeState | null, ownKey?: boolean) => renderToStaticMarkup(createElement(ModelPanelView, { state, ownKey }));

describe("Settings, Model and key", () => {
  it("has the meter with the server's numbers and says whose key draws; nothing about own keys while they do not exist", () => {
    const html = draw(FREE);
    expect(html).toMatch(/role="img" aria-label="6 of 10 free pages left"/);
    expect(html).toContain("Free pages are drawn with our key.");
    expect(html).not.toContain("add your own key");
    expect(html).not.toMatch(/<button|<input|href=/);
  });
  it("with own keys on it says what comes after the free pages", () => {
    expect(draw(FREE, true)).toContain("When they run out, add your own key to keep drawing.");
  });
  it("while the numbers are not known it shows none, and holds the meter's place", () => {
    const html = draw(null);
    expect(html).toMatch(/aria-hidden="true"[^>]*data-reserve="meter"|data-reserve="meter"[^>]*aria-hidden="true"/);
    // what is read: the tags and the held place out
    expect(html.replace(/<div[^>]*data-reserve="meter"[\s\S]*$/, "").replace(/<[^>]+>/g, "")).not.toMatch(/\d/);
    expect(html).toContain("Free pages are drawn with our key.");
  });
});
