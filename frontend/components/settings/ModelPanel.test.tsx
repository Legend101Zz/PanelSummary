import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FreeState } from "@/lib/api";
import { ModelPanelView } from "./ModelPanel";

const FREE: FreeState = { limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: "2026-12-23T00:00:00Z" };
type Props = Parameters<typeof ModelPanelView>[0];
const draw = (state: FreeState | null, over: Partial<Props> = {}) => renderToStaticMarkup(createElement(ModelPanelView, { state, member: true, person: null, ...over })).replace(/&#x27;/g, "'");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("Settings, Model and key", () => {
  it("has the meter with the server's numbers and says whose key draws; nothing about own keys while they do not exist", () => {
    const html = draw(FREE);
    expect(html).toMatch(/role="img" aria-label="6 of 10 free pages left"/);
    expect(html).toContain("Free pages are drawn with our key.");
    expect(html).not.toMatch(/own key|MiniMax/);
    expect(html).not.toMatch(/<button|<input|<select|<fieldset|href=/);
  });
  it("where the server allows a key of their own: what comes after the free pages, and two cards", () => {
    const html = draw(FREE, { person: "u1" });
    expect(html).toContain("When they run out, add your own key to keep drawing.");
    expect(html).toMatch(/<fieldset[^>]*><legend[^>]*>Draw with<\/legend>/);
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(text(html)).toContain("Free pages 6 of 10 left. Drawn with our key. Nothing to set up.");
    expect(text(html)).toContain("My own key Your provider bills you. The key stays in this browser.");
    expect(html).toMatch(/value="ours"[^>]*checked=""|checked=""[^>]*value="ours"/);
    expect(html).not.toContain("Where your key lives");
  });
  it("the site owner has no free pages: no meter and no word of them. Their first card is PanelSummary's key", () => {
    const html = draw(null, { member: false, person: "u1" });
    expect(text(html)).toBe("Draw with PanelSummary's key Nothing to set up. My own key Your provider bills you. The key stays in this browser.");
    expect(html).not.toMatch(/role="img"|data-reserve/);
  });
  it("while the numbers are not known it shows none, and holds the meter's place", () => {
    const html = draw(null);
    expect(html).toMatch(/aria-hidden="true"[^>]*data-reserve="meter"|data-reserve="meter"[^>]*aria-hidden="true"/);
    // what is read: the tags and the held place out
    expect(html.replace(/<div[^>]*data-reserve="meter"[\s\S]*$/, "").replace(/<[^>]+>/g, "")).not.toMatch(/\d/);
    expect(html).toContain("Free pages are drawn with our key.");
    // nor on the card
    expect(text(draw(null, { person: "u1" }))).toContain("Draw with Free pages Drawn with our key. Nothing to set up.");
  });
});
