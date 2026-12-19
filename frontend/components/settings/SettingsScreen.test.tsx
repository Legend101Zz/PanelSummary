import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import { APP_VERSION } from "@/lib/version";
import { SettingsScreen } from "./SettingsScreen";

const html = (features: Features = FEATURES) => renderToStaticMarkup(createElement(SettingsScreen, { features })).replace(/&#x27;/g, "'");

describe("SettingsScreen", () => {
  it("has one h1, a labelled Contents with four links, and four chapters in order", () => {
    const h = html();
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(h).toContain('<nav aria-label="Contents"');
    for (const id of ["reading", "look", "drawing", "about"]) {
      expect(h).toContain(`href="#${id}"`);
      expect(h).toContain(`<section id="${id}"`);
    }
    const order = ["#reading", "#look", "#drawing", "#about"].map((a) => h.indexOf(`href="${a}"`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps the same four panels when accounts are on, because Privacy and Account have no content yet", () => {
    const h = html({ ...FEATURES, accounts: true });
    expect(h).not.toContain('href="#privacy"');
    expect(h).not.toContain('href="#account"');
  });

  it("numbers what it shows 01 to 04 in order, with accounts off and on, in the contents and on the labels", () => {
    for (const f of [FEATURES, { ...FEATURES, accounts: true }]) {
      const h = html(f);
      const nums = [...h.matchAll(/<span class="[^"]*tocNum[^"]*">(\d\d)<\/span>/g)].map((m) => m[1]);
      expect(nums).toEqual(["01", "02", "03", "04"]);
      const labels = [...h.matchAll(/<span class="[^"]*">(\d\d)<\/span><h2 id="(\w+)-title"/g)].map((m) => `${m[1]} ${m[2]}`);
      expect(labels).toEqual(["01 reading", "02 look", "03 drawing", "04 about"]);
    }
  });

  it("does not show a release line under the version", () => {
    expect(html()).not.toMatch(/was released/);
  });

  it("holds the choices that work today: theme radios, reading radios, the plan review switch", () => {
    const h = html();
    expect(h).toContain("Use the system setting");
    expect(h).toContain("A whole page");
    expect(h).toContain("Panel by panel, scrolling");
    expect(h).toContain('role="switch"');
    expect(h).toContain("Review the plan before drawing");
    expect(h.match(/<fieldset/g)).toHaveLength(2);
  });

  it("shows the version from the one source the rail uses, and the privacy text", () => {
    const h = html();
    expect(h).toContain(`PanelSummary ${APP_VERSION}`);
    expect(h).toContain("What leaves your computer");
    expect(h).toContain("go to MiniMax");
  });

  it("offers no sign-in, key or account words", () => {
    expect(html()).not.toMatch(/Sign in|Model and key|Delete account|own key/i);
  });
});
