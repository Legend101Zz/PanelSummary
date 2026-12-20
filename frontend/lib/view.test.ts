import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { MeUser } from "@/lib/api";
import { THEME_SCRIPT } from "./theme";
import { VIEW_KEY, VIEW_SCRIPT, forgetView, parseView, rememberView, viewOf } from "./view";

const OWNER = { id: "u1", name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" } as unknown as MeUser;
const MEMBER = { id: "u2", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member" } as unknown as MeUser;

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => void (data[k] = v),
    removeItem: (k: string) => void delete data[k],
  } as unknown as Storage & { data: Record<string, string> };
}

function fakeRoot() {
  const attrs: Record<string, string> = {};
  const root = {
    attrs,
    setAttribute: (k: string, v: string) => void (attrs[k] = v),
    getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
  };
  return root as unknown as Element & { attrs: Record<string, string> };
}

const throwingStorage = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
} as unknown as Storage;

describe("the remembered view", () => {
  it("the key is ps-view", () => {
    expect(VIEW_KEY).toBe("ps-view");
  });

  it("parses the three views; anything else is a guest", () => {
    expect(parseView("maker")).toBe("maker");
    expect(parseView("member")).toBe("member");
    expect(parseView("guest")).toBe("guest");
    expect(parseView("admin")).toBe("guest");
    expect(parseView("")).toBe("guest");
    expect(parseView(null)).toBe("guest");
    expect(parseView(undefined)).toBe("guest");
  });

  it("only a ready answer has a view: no user is a guest, can make is the maker, else a member", () => {
    expect(viewOf({ status: "loading", user: null, canMake: false })).toBeNull();
    expect(viewOf({ status: "offline", user: null, canMake: false })).toBeNull();
    expect(viewOf({ status: "ready", user: null, canMake: false })).toBe("guest");
    expect(viewOf({ status: "ready", user: MEMBER, canMake: false })).toBe("member");
    expect(viewOf({ status: "ready", user: OWNER, canMake: true })).toBe("maker");
    // a stray canMake with no person is still a guest
    expect(viewOf({ status: "ready", user: null, canMake: true })).toBe("guest");
  });

  it("the head script sets the stored view, else guest", () => {
    const run = (stored: string | null | "throws") => {
      const attrs: Record<string, string> = {};
      const localStorage = {
        getItem: () => {
          if (stored === "throws") throw new Error("blocked");
          return stored;
        },
      };
      const document = { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } };
      new Function("localStorage", "document", VIEW_SCRIPT)(localStorage, document);
      return attrs["data-view"];
    };
    expect(run(null)).toBe("guest");
    expect(run("maker")).toBe("maker");
    expect(run("member")).toBe("member");
    expect(run("guest")).toBe("guest");
    expect(run("admin")).toBe("guest");
    expect(run("throws")).toBe("guest");
  });

  it("the head script still sets a guest when reading the storage object itself throws", () => {
    const attrs: Record<string, string> = {};
    const document = { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } };
    const fn = new Function("document", `var localStorage={get getItem(){throw new Error("blocked")}};${VIEW_SCRIPT}`);
    fn(document);
    expect(attrs["data-view"]).toBe("guest");
  });

  it("a ready answer is remembered; loading and offline are not", () => {
    const s = memoryStorage();
    const root = fakeRoot();
    rememberView({ status: "ready", user: OWNER, canMake: true }, s, root);
    expect(s.getItem("ps-view")).toBe("maker");
    expect(root.getAttribute("data-view")).toBe("maker");
    rememberView({ status: "offline", user: null, canMake: false }, s, root);
    expect(s.getItem("ps-view")).toBe("maker");
    expect(root.getAttribute("data-view")).toBe("maker");
    rememberView({ status: "loading", user: null, canMake: false }, s, root);
    expect(s.getItem("ps-view")).toBe("maker");
    rememberView({ status: "ready", user: MEMBER, canMake: false }, s, root);
    expect(s.getItem("ps-view")).toBe("member");
    expect(root.getAttribute("data-view")).toBe("member");
    rememberView({ status: "ready", user: null, canMake: false }, s, root);
    expect(s.getItem("ps-view")).toBe("guest");
    expect(root.getAttribute("data-view")).toBe("guest");
  });

  it("forgetting clears the key and the page is a guest's", () => {
    const s = memoryStorage({ "ps-view": "maker" });
    const root = fakeRoot();
    root.setAttribute("data-view", "maker");
    forgetView(s, root);
    expect("ps-view" in s.data).toBe(false);
    expect(root.getAttribute("data-view")).toBe("guest");
  });

  it("never throws when storage throws (Safari private mode), and the page still follows the answer", () => {
    const root = fakeRoot();
    expect(() => rememberView({ status: "ready", user: OWNER, canMake: true }, throwingStorage, root)).not.toThrow();
    expect(root.getAttribute("data-view")).toBe("maker");
    expect(() => forgetView(throwingStorage, root)).not.toThrow();
    expect(root.getAttribute("data-view")).toBe("guest");
  });

  it("never throws with no storage and no page", () => {
    expect(() => rememberView({ status: "ready", user: OWNER, canMake: true }, null, null)).not.toThrow();
    expect(() => forgetView(null, null)).not.toThrow();
  });

  it("the head script leaves no global holding the stored string", () => {
    const g = globalThis as Record<string, unknown>;
    const attrs: Record<string, string> = {};
    vi.stubGlobal("localStorage", { getItem: () => "maker" });
    vi.stubGlobal("document", { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } });
    const before = Object.keys(g);
    try {
      (0, eval)(VIEW_SCRIPT);
      expect(attrs["data-view"]).toBe("maker");
      expect(Object.keys(g).filter((k) => !before.includes(k))).toEqual([]);
      expect(g.v).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the layout joins the two head scripts with a semicolon, and the joined script sets both attributes", () => {
    const layout = readFileSync(join(frontendRoot, "app/layout.tsx"), "utf8");
    expect(layout).toContain('__html: THEME_SCRIPT + ";" + VIEW_SCRIPT');
    const attrs: Record<string, string> = {};
    const localStorage = { getItem: (k: string) => (k === "ps-theme" ? "dark" : k === "ps-view" ? "member" : null) };
    const document = { documentElement: { setAttribute: (k: string, v: string) => void (attrs[k] = v) } };
    new Function("localStorage", "document", THEME_SCRIPT + ";" + VIEW_SCRIPT)(localStorage, document);
    expect(attrs).toEqual({ "data-theme": "dark", "data-view": "member" });
  });
});

// ---------------------------------------------------------------------------------------------
// The guard: nothing but view.ts may read the remembered view.
// ---------------------------------------------------------------------------------------------

const frontendRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAMES = ["VIEW_KEY", "VIEW_SCRIPT", "RememberedView", "parseView", "viewOf", "rememberView", "forgetView"];
/** The one name each file outside view.ts may use. */
const ALLOWED: Record<string, string> = { "lib/me.tsx": "rememberView", "lib/api.ts": "forgetView", "app/layout.tsx": "VIEW_SCRIPT" };
const STRING_FORMS: [string, RegExp][] = [
  ["the key or the attribute named in text", /ps-view|data-view/],
  ["a dataset read of view (dot or optional chaining)", /\bdataset\s*\??\.\s*view\b/],
  ["a dataset read of view (bracket)", /\bdataset\s*\??\.?\s*\[\s*['"`]view['"`]\s*\]/],
  ["a dataset read of view (destructuring)", /\{[^}]*\bview\b[^}]*\}\s*=\s*[^;]*\bdataset\b/],
  ["an import of lib/view", /lib\/view["'`]|from\s+["'`]\.\/view["'`]/],
];

/** What a file outside view.ts must not contain. `rel` is its path under frontend/. */
function problemsIn(rel: string, text: string): string[] {
  const found: string[] = [];
  for (const [what, re] of STRING_FORMS) {
    if (what === "an import of lib/view" && rel in ALLOWED) continue;
    if (re.test(text)) found.push(`${rel}: ${what}`);
  }
  for (const name of NAMES) {
    if (new RegExp(`\\b${name}\\b`).test(text) && ALLOWED[rel] !== name) found.push(`${rel}: names ${name}`);
  }
  return found;
}

describe("only view.ts reads the remembered view", () => {
  it("the guard matches every reader form it is meant to catch (positive control)", () => {
    const bad = [
      `el.matches('[data-view="maker"]')`,
      `el.closest("[data-view=maker]")`,
      `document.querySelector("html[data-view=maker]")`,
      `el.getAttribute('data-view')`,
      `el.getAttribute("data-view")`,
      "el.getAttribute(`data-view`)",
      `const v = document.documentElement.dataset.view`,
      `const v = el.dataset?.view`,
      `const v = el.dataset["view"]`,
      `const v = el.dataset?.["view"]`,
      "const v = el.dataset[`view`]",
      `const { view } = document.documentElement.dataset`,
      `const { a, view: v } = el.dataset`,
      `localStorage.getItem('ps-view')`,
      `localStorage.getItem("ps-view")`,
      "localStorage.getItem(`ps-view`)",
      `import { parseView } from "@/lib/view"`,
      `parseView(x)`,
      `viewOf(me)`,
      `const k = VIEW_KEY`,
      `import { VIEW_KEY } from "./view"`,
      `type T = RememberedView`,
    ];
    for (const line of bad) expect(problemsIn("components/x.tsx", line), line).not.toEqual([]);
  });

  it("the guard lets through the one name each allowed file needs, and unrelated dataset reads", () => {
    expect(problemsIn("lib/me.tsx", `import { rememberView } from "@/lib/view";\nrememberView(s)`)).toEqual([]);
    expect(problemsIn("lib/api.ts", `import { forgetView } from "@/lib/view";\nforgetView()`)).toEqual([]);
    expect(problemsIn("app/layout.tsx", `import { VIEW_SCRIPT } from "@/lib/view";\nVIEW_SCRIPT`)).toEqual([]);
    expect(problemsIn("components/shelf/Stand.tsx", `el.dataset.stop; (e.target as HTMLElement).dataset?.stop; const { stop } = el.dataset`)).toEqual([]);
    // an allowed file may not name another of the names
    expect(problemsIn("lib/me.tsx", `viewOf(me)`)).not.toEqual([]);
    expect(problemsIn("lib/api.ts", `rememberView(me)`)).not.toEqual([]);
    expect(problemsIn("lib/me.tsx", `localStorage.getItem('ps-view')`)).not.toEqual([]);
  });

  it("no file under app/, components/ or lib/ (tests and view.ts aside) breaks the guard", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name !== "node_modules" && name !== ".next") walk(p);
        } else if (/\.(tsx?|css|mjs|js)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const rel = p.slice(frontendRoot.length + 1);
          if (rel !== "lib/view.ts") hits.push(...problemsIn(rel, readFileSync(p, "utf8")));
        }
      }
    };
    for (const d of ["app", "components", "lib"]) walk(join(frontendRoot, d));
    expect(hits).toEqual([]);
  });
});
