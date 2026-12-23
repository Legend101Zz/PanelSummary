import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChoiceCard, TicketIcon } from "@/components/ui";

const draw = (checked: boolean) => renderToStaticMarkup(createElement(ChoiceCard, { name: "who", value: "ours", checked, onChange: () => undefined, icon: createElement(TicketIcon), title: "Free pages", children: "Nothing to set up." }));

describe("ChoiceCard", () => {
  it("is a real radio input in a label, so the arrow keys move between the cards of one name", () => {
    const html = draw(true);
    expect(html).toMatch(/^<label/);
    const input = html.match(/<input[^>]*>/)![0];
    for (const part of ['type="radio"', 'name="who"', 'value="ours"', 'checked=""']) expect(input).toContain(part);
    expect(draw(false).match(/<input[^>]*>/)![0]).not.toContain("checked");
  });
  it("is named by its title and described by its text", () => {
    const html = draw(false);
    const at = (attr: string) => html.match(new RegExp(`${attr}="([^"]+)"`))![1];
    expect(html).toContain(`<span id="${at("aria-labelledby")}">Free pages</span>`);
    expect(html).toMatch(new RegExp(`<span id="${at("aria-describedby")}"[^>]*>Nothing to set up.</span>`));
  });
  it("has the values of the frame: a chosen card has a dot, a tint and a hard shadow, never only a colour", () => {
    const css = readFileSync(new URL("./ChoiceCard.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.card \{[^}]*gap: 6px;[^}]*padding: 14px 16px;[^}]*border: var\(--app-border\) solid var\(--app-line\);[^}]*border-radius: 8px;/);
    expect(css).toMatch(/\.card:has\(\.dot:checked\) \{[^}]*background: var\(--app-tint-sky\);[^}]*box-shadow: 5px 5px 0 var\(--app-ink\);/);
    expect(css).toMatch(/\.dot \{[^}]*width: 22px;[^}]*height: 22px;/);
    expect(css).toMatch(/\.dot:checked \{[^}]*radial-gradient\(var\(--app-ink\) 0 5px, var\(--app-card\) 6px\)/);
    expect(css).toMatch(/outline: 3px solid var\(--app-focus\); outline-offset: 3px/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
