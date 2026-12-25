import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Modal, focusThePage } from "./Modal";

/** A page's <main> (#main) and a document whose activeElement is what took focus last. `takes`: whether focus() lands on it. */
function setup({ takes, own = false }: { takes: boolean; own?: boolean }) {
  const attrs: Record<string, string> = own ? { tabindex: "-1" } : {};
  const listeners: Array<{ type: string; run: () => void }> = [];
  const doc = { activeElement: null as unknown };
  const page = {
    style: { outline: "2px dashed red" },
    hasAttribute: (k: string) => k in attrs,
    setAttribute: (k: string, v: string) => void (attrs[k] = v),
    removeAttribute: (k: string) => void delete attrs[k],
    addEventListener: (type: string, run: () => void) => void listeners.push({ type, run }),
    removeEventListener: (type: string, run: () => void) => {
      const i = listeners.findIndex((l) => l.type === type && l.run === run);
      if (i >= 0) listeners.splice(i, 1);
    },
    focus: () => {
      if (takes) doc.activeElement = page;
    },
  };
  const g = globalThis as Record<string, unknown>;
  const saved = g.document;
  g.document = Object.assign(doc, { getElementById: (id: string) => (id === "main" ? page : null), querySelector: () => null });
  return {
    attrs,
    page,
    listeners,
    blur: () => {
      doc.activeElement = null;
      for (const l of listeners.filter((x) => x.type === "blur")) {
        listeners.splice(listeners.indexOf(l), 1);
        l.run();
      }
    },
    restore: () => void (g.document = saved),
  };
}

describe("focusThePage (where focus goes when a dialog leaves with no opener to go back to)", () => {
  let restore = () => undefined as void;
  afterEach(() => restore());

  it("a page that takes focus: tabindex -1 and no ring while it has focus, both undone when it loses it", () => {
    const t = setup({ takes: true });
    restore = t.restore;
    focusThePage();
    expect(t.attrs.tabindex).toBe("-1");
    expect(t.page.style.outline).toBe("none");
    expect(t.listeners.map((l) => l.type)).toEqual(["blur"]);
    t.blur();
    expect(t.attrs.tabindex).toBeUndefined();
    expect(t.page.style.outline).toBe("2px dashed red");
  });

  it("a page that does NOT take focus (hidden, inert): the tabindex and the outline are undone at once, and no listener is left", () => {
    const t = setup({ takes: false });
    restore = t.restore;
    focusThePage();
    expect(t.attrs.tabindex).toBeUndefined();
    expect(t.page.style.outline).toBe("2px dashed red");
    expect(t.listeners).toHaveLength(0);
  });

  it("a page with its own tabindex keeps it, either way", () => {
    for (const takes of [true, false]) {
      const t = setup({ takes, own: true });
      restore = t.restore;
      focusThePage();
      if (takes) t.blur();
      expect(t.attrs.tabindex).toBe("-1");
      expect(t.page.style.outline).toBe("2px dashed red");
      expect(t.listeners).toHaveLength(0);
      t.restore();
    }
  });
});

describe("a dialog that is busy (something is being taken away)", () => {
  const html = (busy: boolean) => renderToStaticMarkup(createElement(Modal, { label: "Remove", onClose: () => undefined, busy, children: "x" }));
  const closeButton = (h: string) => h.match(/<button[^>]*aria-label="Close"[^>]*>/)?.[0] ?? "";
  it("has its Close button off, and on otherwise: off as every button here is off (aria-disabled), so focus on it is not lost", () => {
    expect(closeButton(html(true))).toMatch(/ aria-disabled="true"/);
    expect(closeButton(html(true))).not.toMatch(/ disabled/);
    expect(closeButton(html(false))).not.toContain("disabled");
  });
});
