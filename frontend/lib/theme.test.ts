import { describe, expect, it } from "vitest";
import { THEME_COLORS, THEME_COLOR_ID, THEME_KEY, THEME_SCRIPT, applyTheme, applyThemeColor, parseTheme, readTheme, resolveTheme, themeAttribute, themeColorStale, toggleTheme, writeTheme } from "./theme";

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

// A tiny head: children in order, a meta that can be found by id and removed.
function fakeHead() {
  const children: Array<Record<string, unknown>> = [{ tag: "meta", name: "theme-color", media: "(prefers-color-scheme: light)" }];
  const document = {
    documentElement: { setAttribute: () => undefined, removeAttribute: () => undefined },
    createElement: (tag: string) => {
      const el: Record<string, unknown> = { tag };
      el.remove = () => void children.splice(children.indexOf(el), 1);
      el.setAttribute = (k: string, v: string) => void (el[k] = v);
      return el;
    },
    getElementById: (id: string) => children.find((c) => c.id === id) ?? null,
    head: {
      get firstChild() {
        return children[0] ?? null;
      },
      insertBefore: (el: Record<string, unknown>, ref: Record<string, unknown> | null) => {
        const i = ref ? children.indexOf(ref) : children.length;
        children.splice(i < 0 ? children.length : i, 0, el);
      },
    },
  };
  return { document, children };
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

  it("applyThemeColor adds, updates in place and removes the meta", () => {
    const { document, children } = fakeHead();
    const doc = document as unknown as Document;
    applyThemeColor("dark", doc);
    expect(children).toHaveLength(2);
    expect(children[0]).toMatchObject({ id: THEME_COLOR_ID, name: "theme-color", content: "#0E1424" });
    applyThemeColor("light", doc);
    expect(children).toHaveLength(2);
    expect(children[0]).toMatchObject({ id: THEME_COLOR_ID, content: "#F4EFE3" });
    applyThemeColor("system", doc);
    expect(children).toHaveLength(1);
    expect(document.getElementById(THEME_COLOR_ID)).toBeNull();
    applyThemeColor("system", doc);
    expect(children).toHaveLength(1);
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
      expect(children).toHaveLength(1);
    } finally {
      (globalThis as { document?: unknown }).document = orig;
    }
  });

  it("themeColorStale: a chosen theme needs its own meta first; system needs none of ours", () => {
    const mine = (content: string) => ({ id: THEME_COLOR_ID, content });
    expect(themeColorStale("dark", mine("#0E1424"))).toBe(false);
    expect(themeColorStale("light", mine("#F4EFE3"))).toBe(false);
    expect(themeColorStale("dark", mine("#F4EFE3"))).toBe(true);
    expect(themeColorStale("dark", { id: "", content: "#0E1424" })).toBe(true);
    expect(themeColorStale("dark", null)).toBe(true);
    expect(themeColorStale("system", null)).toBe(false);
    expect(themeColorStale("system", { id: "", content: "#0E1424" })).toBe(false);
    expect(themeColorStale("system", mine("#0E1424"))).toBe(true);
  });
});
