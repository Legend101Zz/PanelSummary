import { describe, expect, it, vi } from "vitest";
import { THEME_COLORS, THEME_COLOR_ID, THEME_COLOR_OFF, THEME_KEY, THEME_SCRIPT, applyTheme, applyThemeColor, followStoredTheme, keepThemeColor, parseTheme, readTheme, resolveTheme, themeAttribute, themeColorStale, toggleTheme, writeTheme } from "./theme";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => void (data[k] = v),
    removeItem: (k: string) => void delete data[k],
  };
}

describe("theme", () => {
  it("parses only light and dark; everything else is system", () => {
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme("system")).toBe("system");
    expect(parseTheme("blue")).toBe("system");
    expect(parseTheme(null)).toBe("system");
    expect(parseTheme(undefined)).toBe("system");
  });

  it("resolves system by the system setting and an explicit choice by itself", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("toggles between light and dark from what is on screen", () => {
    expect(toggleTheme("system", true)).toBe("light");
    expect(toggleTheme("system", false)).toBe("dark");
    expect(toggleTheme("light", false)).toBe("dark");
    expect(toggleTheme("dark", true)).toBe("light");
  });

  it("maps a choice to the html attribute", () => {
    expect(themeAttribute("light")).toBe("light");
    expect(themeAttribute("dark")).toBe("dark");
    expect(themeAttribute("system")).toBeNull();
  });

  it("reads and writes the choice in storage", () => {
    const s = memoryStorage();
    expect(readTheme(s)).toBe("system");
    writeTheme("dark", s);
    expect(s.data[THEME_KEY]).toBe("dark");
    expect(readTheme(s)).toBe("dark");
    writeTheme("system", s);
    expect(THEME_KEY in s.data).toBe(false);
  });

  it("survives storage that throws", () => {
    const bad = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readTheme(bad)).toBe("system");
    expect(() => writeTheme("dark", bad)).not.toThrow();
  });

  it("sets and removes the attribute", () => {
    const attrs: Record<string, string> = {};
    const el = { setAttribute: (k: string, v: string) => void (attrs[k] = v), removeAttribute: (k: string) => void delete attrs[k] };
    applyTheme("dark", el);
    expect(attrs["data-theme"]).toBe("dark");
    applyTheme("system", el);
    expect("data-theme" in attrs).toBe(false);
  });

  it("the inline script sets the attribute for a stored choice and ignores bad values", () => {
    const run = (stored: string | null, throws = false) => {
      const attrs: Record<string, string> = {};
      const localStorage = {
        getItem: () => {
          if (throws) throw new Error("blocked");
          return stored;
        },
      };
      const document = { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } };
      new Function("localStorage", "document", THEME_SCRIPT)(localStorage, document);
      return attrs["data-theme"];
    };
    expect(run("dark")).toBe("dark");
    expect(run("light")).toBe("light");
    expect(run("system")).toBeUndefined();
    expect(run(null)).toBeUndefined();
    expect(run("dark", true)).toBeUndefined();
  });

  it("keeps the storage read in the inline script", () => {
    expect(THEME_SCRIPT).toContain('localStorage.getItem("ps-theme")');
  });
});

// A tiny head: children in order, a meta that can be found by id. A removal is counted: our meta must never be removed.
function fakeHead() {
  const children: Array<Record<string, unknown>> = [{ tag: "meta", name: "theme-color", media: "(prefers-color-scheme: light)" }];
  const removed = { count: 0 };
  const document = {
    documentElement: { setAttribute: () => undefined, removeAttribute: () => undefined },
    createElement: (tag: string) => {
      const el: Record<string, unknown> = { tag };
      el.remove = () => {
        removed.count++;
        children.splice(children.indexOf(el), 1);
      };
      el.setAttribute = (k: string, v: string) => void (el[k] = v);
      el.removeAttribute = (k: string) => void delete el[k];
      return el;
    },
    getElementById: (id: string) => children.find((c) => c.id === id) ?? null,
    head: {
      get firstChild() {
        return children[0] ?? null;
      },
      // as the DOM does: a node that is already in the head moves
      insertBefore: (el: Record<string, unknown>, ref: Record<string, unknown> | null) => {
        if (el === ref) return;
        if (children.includes(el)) children.splice(children.indexOf(el), 1);
        const i = ref ? children.indexOf(ref) : children.length;
        children.splice(i < 0 ? children.length : i, 0, el);
      },
    },
  };
  return { document, children, removed };
}

describe("the browser bar follows the choice", () => {
  it("has the two colours of the night and day papers", () => {
    expect(THEME_COLORS).toEqual({ light: "#F4EFE3", dark: "#0E1424" });
    expect(THEME_COLOR_ID).toBe("ps-theme-color");
  });

  const runScript = (stored: string | null, throws = false) => {
    const { document, children } = fakeHead();
    const localStorage = {
      getItem: () => {
        if (throws) throw new Error("blocked");
        return stored;
      },
    };
    new Function("localStorage", "document", THEME_SCRIPT)(localStorage, document);
    return children;
  };

  it("the inline script puts the colour first in the head for a stored Dark", () => {
    const children = runScript("dark");
    expect(children).toHaveLength(2);
    expect(children[0]).toMatchObject({ tag: "meta", name: "theme-color", id: THEME_COLOR_ID, content: "#0E1424" });
    expect(children[1]).toMatchObject({ media: "(prefers-color-scheme: light)" });
  });

  it("the inline script does the same for a stored Light, and adds nothing otherwise", () => {
    expect(runScript("light")[0]).toMatchObject({ id: THEME_COLOR_ID, content: "#F4EFE3" });
    expect(runScript(null)).toHaveLength(1);
    expect(runScript("system")).toHaveLength(1);
    expect(runScript("dark", true)).toHaveLength(1);
  });

  it("the inline script keeps the attribute when the head cannot take the meta", () => {
    const attrs: Record<string, string> = {};
    const document = {
      documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) },
      createElement: () => {
        throw new Error("no head yet");
      },
    };
    expect(() => new Function("localStorage", "document", THEME_SCRIPT)({ getItem: () => "dark" }, document)).not.toThrow();
    expect(attrs["data-theme"]).toBe("dark");
  });

  it("applyThemeColor adds the meta and updates it in place", () => {
    const { document, children } = fakeHead();
    const doc = document as unknown as Document;
    applyThemeColor("dark", doc);
    expect(children).toHaveLength(2);
    expect(children[0]).toMatchObject({ id: THEME_COLOR_ID, name: "theme-color", content: "#0E1424" });
    expect(children[0].media).toBeUndefined();
    applyThemeColor("light", doc);
    expect(children).toHaveLength(2);
    expect(children[0]).toMatchObject({ id: THEME_COLOR_ID, content: "#F4EFE3" });
  });

  it("System never removes our meta (React may own it: it takes a meta over at hydration by name and content): it applies to nothing", () => {
    const { document, children, removed } = fakeHead();
    const doc = document as unknown as Document;
    applyThemeColor("dark", doc);
    const ours = children[0];
    applyThemeColor("system", doc);
    expect(removed.count).toBe(0);
    expect(children).toHaveLength(2);
    expect(document.getElementById(THEME_COLOR_ID)).toBe(ours);
    // a meta with media "not all" applies to no browser: the layout's two media-query metas decide, so the bar follows the system
    expect(ours.media).toBe(THEME_COLOR_OFF);
    applyThemeColor("system", doc);
    expect(children).toHaveLength(2);
    // a chosen theme again: the same element, applying to every browser, first
    applyThemeColor("light", doc);
    expect(removed.count).toBe(0);
    expect(children[0]).toBe(ours);
    expect(ours.media).toBeUndefined();
    expect(ours.content).toBe("#F4EFE3");
  });

  it("a chosen theme moves our meta to the front when it is not first (the same element, never removed and made again)", () => {
    const { document, children, removed } = fakeHead();
    const doc = document as unknown as Document;
    applyThemeColor("dark", doc);
    const ours = children[0];
    // the head was rebuilt with the media metas in front of ours
    children.push(children.shift() as Record<string, unknown>);
    expect(children[0]).not.toBe(ours);
    applyThemeColor("dark", doc);
    expect(children[0]).toBe(ours);
    expect(children).toHaveLength(2);
    expect(removed.count).toBe(0);
  });

  it("applyThemeColor does nothing without a document", () => {
    expect(() => applyThemeColor("dark", null)).not.toThrow();
  });

  it("applyTheme sets the meta too", () => {
    const { document, children } = fakeHead();
    const attrs: Record<string, string> = {};
    const el = { setAttribute: (k: string, v: string) => void (attrs[k] = v), removeAttribute: (k: string) => void delete attrs[k] };
    const orig = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = document;
    try {
      applyTheme("dark", el);
      expect(children[0]).toMatchObject({ id: THEME_COLOR_ID, content: "#0E1424" });
      applyTheme("system", el);
      expect(children).toHaveLength(2);
      expect(children[0]).toMatchObject({ id: THEME_COLOR_ID, media: THEME_COLOR_OFF });
    } finally {
      (globalThis as { document?: unknown }).document = orig;
    }
  });

  it("themeColorStale: a chosen theme needs its own meta first, for every browser; System needs ours to apply to nothing (or none)", () => {
    const mine = (content: string, media: string | null = null) => ({ id: THEME_COLOR_ID, content, media });
    const theirs = { id: "", content: "#0E1424", media: "(prefers-color-scheme: dark)" };
    expect(themeColorStale("dark", mine("#0E1424"))).toBe(false);
    expect(themeColorStale("light", mine("#F4EFE3"))).toBe(false);
    expect(themeColorStale("dark", mine("#F4EFE3"))).toBe(true);
    expect(themeColorStale("dark", mine("#0E1424", THEME_COLOR_OFF))).toBe(true);
    expect(themeColorStale("dark", theirs, mine("#0E1424"))).toBe(true);
    expect(themeColorStale("dark", null)).toBe(true);
    expect(themeColorStale("system", null)).toBe(false);
    expect(themeColorStale("system", theirs, null)).toBe(false);
    expect(themeColorStale("system", mine("#0E1424", THEME_COLOR_OFF))).toBe(false);
    expect(themeColorStale("system", theirs, mine("#0E1424", THEME_COLOR_OFF))).toBe(false);
    expect(themeColorStale("system", mine("#0E1424"))).toBe(true);
    expect(themeColorStale("system", theirs, mine("#0E1424"))).toBe(true);
  });

  describe("keepThemeColor", () => {
    type Meta = { tag: string; id: string; name: string; content: string; media?: string; remove: () => void };
    /** A head with a MutationObserver that fires on demand: enough to see what keepThemeColor does. A removal is counted. */
    const attrs = (el: Meta) => ({
      setAttribute: (k: string, v: string) => void ((el as unknown as Record<string, string>)[k] = v),
      removeAttribute: (k: string) => void delete (el as unknown as Record<string, string>)[k],
      getAttribute: (k: string) => (k === "content" ? el.content : k === "media" ? (el.media ?? null) : null),
    });
    function setup(stored: string | null) {
      const children: Meta[] = [];
      const removed = { count: 0 };
      const drop = (m: Meta) => {
        removed.count++;
        children.splice(children.indexOf(m), 1);
      };
      const mk = (id: string, content: string, media?: string): Meta => {
        const m: Meta = {
          tag: "meta",
          id,
          name: "theme-color",
          content,
          media,
          remove: () => drop(m),
        };
        return m;
      };
      children.push(mk("", "#F4EFE3", "(prefers-color-scheme: light)"), mk("", "#0E1424", "(prefers-color-scheme: dark)"));
      let fire: (() => void) | null = null;
      let disconnected = 0;
      let observed: unknown = null;
      const head = {
        querySelector: () => children.find((c) => c.name === "theme-color") ?? null,
        // as the DOM does: a node that is already in the head moves
        insertBefore: (el: Meta, ref: Meta | null) => {
          if (el === ref) return;
          if (children.includes(el)) children.splice(children.indexOf(el), 1);
          const i = ref ? children.indexOf(ref) : children.length;
          children.splice(i < 0 ? children.length : i, 0, el);
        },
        get firstChild() {
          return children[0] ?? null;
        },
      };
      const document = {
        head,
        getElementById: (id: string) => children.find((c) => c.id === id) ?? null,
        createElement: () => {
          const el: Meta = {
            tag: "meta",
            id: "",
            name: "",
            content: "",
            remove: () => drop(el),
          };
          return Object.assign(el, attrs(el));
        },
      };
      // a node's attributes, as keepThemeColor reads and writes them
      for (const c of children) Object.assign(c, attrs(c));
      const g = globalThis as Record<string, unknown>;
      const saved = { document: g.document, MutationObserver: g.MutationObserver, localStorage: g.localStorage };
      g.document = document;
      g.localStorage = { getItem: () => stored };
      g.MutationObserver = class {
        constructor(cb: () => void) {
          fire = cb;
        }
        observe(target: unknown) {
          observed = target;
        }
        disconnect() {
          disconnected++;
          fire = null;
        }
      };
      return {
        children,
        head,
        fire: () => fire?.(),
        disconnected: () => disconnected,
        observed: () => observed,
        restore: () => Object.assign(g, saved),
        mine: () => children.find((c) => c.id === THEME_COLOR_ID),
        removed,
      };
    }

    it("puts the chosen colour back first after the head was rebuilt, and settles (no loop)", () => {
      const t = setup("dark");
      try {
        const stop = keepThemeColor();
        expect(t.observed()).toBe(t.head);
        expect(t.children[0]).toMatchObject({ id: THEME_COLOR_ID, content: "#0E1424" });
        // Next.js rebuilds the head's metas and drops ours
        t.children.splice(0, t.children.length, ...t.children.filter((c) => c.id !== THEME_COLOR_ID));
        expect(t.mine()).toBeUndefined();
        t.fire();
        expect(t.children[0]).toMatchObject({ id: THEME_COLOR_ID, content: "#0E1424" });
        const n = t.children.length;
        t.fire();
        t.fire();
        expect(t.children).toHaveLength(n);
        stop();
        expect(t.disconnected()).toBe(1);
      } finally {
        t.restore();
      }
    });

    it("for System it keeps ours, applying to nothing, beside the two media metas: no meta is ever removed", () => {
      const t = setup("dark");
      try {
        keepThemeColor();
        const ours = t.mine();
        expect(ours).toBeDefined();
        (globalThis as { localStorage: unknown }).localStorage = { getItem: () => null };
        t.fire();
        expect(t.mine()).toBe(ours);
        expect(ours?.media).toBe(THEME_COLOR_OFF);
        expect(t.children).toHaveLength(3);
        t.fire();
        expect(t.children).toHaveLength(3);
        expect(t.removed.count).toBe(0);
      } finally {
        t.restore();
      }
    });

    it("when the head was rebuilt with the media metas in front of ours, ours moves back to the front: the same element, not removed", () => {
      const t = setup("dark");
      try {
        keepThemeColor();
        const ours = t.mine();
        expect(t.children[0]).toBe(ours);
        t.children.push(t.children.shift() as Meta);
        t.fire();
        expect(t.children[0]).toBe(ours);
        expect(t.children).toHaveLength(3);
        expect(t.removed.count).toBe(0);
      } finally {
        t.restore();
      }
    });

    it("does nothing without a document", () => {
      const g = globalThis as Record<string, unknown>;
      const saved = g.document;
      delete g.document;
      try {
        expect(() => keepThemeColor()()).not.toThrow();
      } finally {
        g.document = saved;
      }
    });
  });
});

describe("another tab changes the theme", () => {
  it("followStoredTheme: a storage event for the theme key, or a cleared storage, applies the stored theme once", () => {
    for (const key of [THEME_KEY, null]) {
      const apply = vi.fn();
      followStoredTheme({ key }, apply, () => "dark");
      expect(apply).toHaveBeenCalledTimes(1);
      expect(apply).toHaveBeenCalledWith("dark");
    }
  });

  it("followStoredTheme: an event for any other key does nothing", () => {
    const apply = vi.fn();
    followStoredTheme({ key: "ps-view" }, apply, () => "dark");
    followStoredTheme({ key: "" }, apply, () => "dark");
    expect(apply).not.toHaveBeenCalled();
  });

  /**
   * One tab with no lamp and no Settings (a book page, the reader, /upload): only what the root layout mounts for every page runs
   * (ThemeColorKeeper: keepThemeColor). No useTheme user is mounted, so nothing of useTheme.ts listens.
   */
  function tab(stored: string | null) {
    type L = (e: { key: string | null }) => void;
    type Meta = { id: string; name: string; content: string; media?: string; remove: () => void; setAttribute: (k: string, v: string) => void; removeAttribute: (k: string) => void; getAttribute: (k: string) => string | null };
    const listeners: Record<string, L[]> = {};
    const children: Meta[] = [];
    const meta = (): Meta => {
      const m: Meta = {
        id: "",
        name: "",
        content: "",
        remove: () => void children.splice(children.indexOf(m), 1),
        setAttribute: (k, v) => void ((m as unknown as Record<string, string>)[k] = v),
        removeAttribute: (k) => void delete (m as unknown as Record<string, string>)[k],
        getAttribute: (k) => (k === "content" ? m.content : k === "media" ? (m.media ?? null) : null),
      };
      return m;
    };
    for (const [content, media] of [["#F4EFE3", "light"], ["#0E1424", "dark"]]) Object.assign(children[children.push(meta()) - 1], { name: "theme-color", content, media });
    const attrs: Record<string, string> = {};
    const store = { value: stored };
    const g = globalThis as Record<string, unknown>;
    const saved = { window: g.window, document: g.document, localStorage: g.localStorage, MutationObserver: g.MutationObserver };
    g.window = {
      addEventListener: (t: string, l: L) => void (listeners[t] ??= []).push(l),
      removeEventListener: (t: string, l: L) => void (listeners[t] = (listeners[t] ?? []).filter((x) => x !== l)),
    };
    g.document = {
      documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v), removeAttribute: (k: string) => void delete attrs[k] },
      head: {
        querySelector: () => children.find((c) => c.name === "theme-color") ?? null,
        insertBefore: (el: Meta, ref: Meta | null) => {
          if (el === ref) return;
          if (children.includes(el)) children.splice(children.indexOf(el), 1);
          children.splice(ref ? children.indexOf(ref) : children.length, 0, el);
        },
        get firstChild() {
          return children[0] ?? null;
        },
      },
      getElementById: (id: string) => children.find((c) => c.id === id) ?? null,
      createElement: meta,
    };
    g.localStorage = { getItem: (k: string) => (k === THEME_KEY ? store.value : null) };
    g.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    if (stored === "light" || stored === "dark") attrs["data-theme"] = stored;
    return {
      store,
      attrs,
      listeners,
      /** The other tab wrote the key (or cleared storage): the browser fires `storage` here. */
      storage: (key: string | null) => (listeners.storage ?? []).forEach((l) => l({ key })),
      first: () => children.find((c) => c.name === "theme-color") ?? null,
      restore: () => Object.assign(g, saved),
    };
  }

  it("the keeper of every page follows it: data-theme and the browser-bar meta change at once, with no useTheme user mounted", () => {
    const t = tab("dark");
    try {
      const stop = keepThemeColor();
      expect(t.attrs["data-theme"]).toBe("dark");
      expect(t.first()).toMatchObject({ id: THEME_COLOR_ID, content: THEME_COLORS.dark });
      // the lamp in the other tab switches to light
      t.store.value = "light";
      t.storage(THEME_KEY);
      expect(t.attrs["data-theme"]).toBe("light");
      expect(t.first()).toMatchObject({ id: THEME_COLOR_ID, content: THEME_COLORS.light });
      // another key: nothing
      t.store.value = "dark";
      t.storage("ps-view");
      expect(t.attrs["data-theme"]).toBe("light");
      // storage cleared there: System here (no attribute; our meta stays, applying to nothing, so the media metas decide)
      t.store.value = null;
      t.storage(null);
      expect(t.attrs["data-theme"]).toBeUndefined();
      expect(t.first()).toMatchObject({ id: THEME_COLOR_ID, media: THEME_COLOR_OFF });
      stop();
      expect(t.listeners.storage ?? []).toHaveLength(0);
    } finally {
      t.restore();
    }
  });

  it("the keeper adds ONE storage listener, and its stop takes it away", () => {
    const t = tab(null);
    try {
      const stop = keepThemeColor();
      expect(t.listeners.storage).toHaveLength(1);
      stop();
      expect(t.listeners.storage ?? []).toHaveLength(0);
    } finally {
      t.restore();
    }
  });
});
