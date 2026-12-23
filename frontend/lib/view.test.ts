import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { MeUser } from "@/lib/api";
import { THEME_SCRIPT } from "./theme";
import { VIEW_KEY, VIEW_SCRIPT, forgetView, parseView, rememberLast, rememberView, viewOf } from "./view";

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

  it("what the shelf and a book page were the last time is remembered beside it, and the ordinary page is forgotten again", () => {
    const s = memoryStorage({ "ps-view": "maker" });
    const root = fakeRoot();
    rememberLast("shelf", "first", s, root);
    rememberLast("book", "other", s, root);
    expect(s.data).toEqual({ "ps-view": "maker", "ps-view-shelf": "first", "ps-view-book": "other" });
    expect(root.attrs).toEqual({ "data-view-shelf": "first", "data-view-book": "other" });
    rememberLast("shelf", "saved", s, root);
    rememberLast("book", null, s, root);
    expect(s.data).toEqual({ "ps-view": "maker", "ps-view-shelf": "saved" });
    expect(root.attrs).toEqual({ "data-view-shelf": "saved", "data-view-book": "" });
    // the next person on this browser starts with none of it
    forgetView(s, root);
    expect(s.data).toEqual({});
    expect(root.attrs).toEqual({ "data-view": "guest", "data-view-shelf": "", "data-view-book": "" });
    expect(() => rememberLast("shelf", "first", throwingStorage, root)).not.toThrow();
    expect(root.attrs["data-view-shelf"]).toBe("first");
    expect(() => rememberLast("book", "other", null, null)).not.toThrow();
  });

  it("the head script sets only what it knows of them", () => {
    const run = (data: Record<string, string>) => {
      const root = fakeRoot();
      new Function("localStorage", "document", VIEW_SCRIPT)(memoryStorage(data), { documentElement: root });
      return root.attrs;
    };
    expect(run({ "ps-view": "maker", "ps-view-shelf": "first", "ps-view-book": "other" })).toEqual({ "data-view": "maker", "data-view-shelf": "first", "data-view-book": "other" });
    expect(run({ "ps-view": "member", "ps-view-shelf": "saved" })).toEqual({ "data-view": "member", "data-view-shelf": "saved" });
    expect(run({ "ps-view": "maker", "ps-view-shelf": "all", "ps-view-book": "mine" })).toEqual({ "data-view": "maker" });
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
const NAMES = ["VIEW_KEY", "VIEW_SCRIPT", "RememberedView", "parseView", "viewOf", "rememberView", "rememberLast", "forgetView"];
/** The one name each file outside view.ts may use. */
const ALLOWED: Record<string, string> = {
  "lib/me.tsx": "rememberView", "lib/api.ts": "forgetView", "app/layout.tsx": "VIEW_SCRIPT",
  "components/shelf/ShelfScreen.tsx": "rememberLast", "app/(app)/books/[id]/page.tsx": "rememberLast",
};
const STRING_FORMS: [string, RegExp][] = [
  ["the key or the attribute named in text", /ps-view|data-view/i],
  ["a dataset read of view (dot or optional chaining)", /\bdataset\s*\??\.\s*view(?:Shelf|Book)?\b/],
  ["a dataset read of view (bracket)", /\bdataset\s*\??\.?\s*\[\s*['"`]view(?:Shelf|Book)?['"`]\s*\]/],
  ["a dataset read of view (destructuring)", /\{[^}]*\bview(?:Shelf|Book)?\b[^}]*\}\s*=\s*[^;]*\bdataset\b/],
  ["an import of lib/view", /lib\/view["'`]|from\s+["'`]\.\/view["'`]/],
];

/**
 * A stylesheet may use the remembered view in one way: to size empty space.
 *  - Selector: `:global(html[data-view="maker"|"member"|"guest"]) .local`, or the same with `data-view-shelf="first"|"saved"` or
 *    `data-view-book="other"`, and nothing else (one local class, no pseudo, no descendant).
 *  - Declarations: min-height, height, display, grid-template-* and grid-auto-* only. No content, visibility, opacity, colour or custom property.
 *  - The one exception, LAMP_PLACE: where the lamp of the loading shelf hangs, clear of the plate that is coming. The lamp is there for everybody
 *    in every state; only its place along the wall follows the last visit.
 * Comments are not read. Rules inside @media or @supports count the same. `rel` is the file's path under frontend/.
 */
const VIEW_SELECTOR = /^:global\(html\[(?:data-view="(?:maker|member|guest)"|data-view-shelf="(?:first|saved)"|data-view-book="other")\]\)\s+\.[A-Za-z][A-Za-z0-9]*$/;
const SPACE_ONLY = /^(?:min-height|height|display|grid-template-[a-z-]+|grid-auto-[a-z-]+)$/;
const LAMP_PLACE = /^:global\(html\[data-view-shelf="saved"\]\) \.skStand \{ --plate-end: var\(--plate-end-saved\); \}$/;

/** CSS escapes undone, so `data\-view` and `\64 ata-view` read as `data-view`: `\` + 1 to 6 hex digits (+ one space) is that character, `\` + any other character is that character. */
function unescapeCss(css: string): string {
  return css.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n])/g, (_, hex: string | undefined, ch: string | undefined) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xfffd, 0x10ffff)) : (ch as string)));
}

function cssProblems(rel: string, text: string): string[] {
  const found: string[] = [];
  const css = unescapeCss(text.replace(/\/\*[\s\S]*?\*\//g, ""));
  if (/ps-view/i.test(css)) found.push(`${rel}: names the storage key`);
  // `selector { body }` with no braces inside the body; an @media wrapper is skipped because its own body holds a brace
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].trim();
    if (!/data-view/i.test(selectors) || LAMP_PLACE.test(m[0].trim())) continue;
    const parts = selectors.split(",").map((s) => s.trim());
    for (const part of parts) if (!VIEW_SELECTOR.test(part)) found.push(`${rel}: selector "${part}" is not :global(html[data-view="..."]) followed by one local class`);
    for (const decl of m[2].split(";")) {
      const name = decl.split(":")[0].trim();
      if (name && !SPACE_ONLY.test(name)) found.push(`${rel}: "${selectors}" declares ${name}, which is not space`);
    }
  }
  // every mention of the attribute must have been in a rule we just checked
  const mentions = (css.match(/data-view/gi) ?? []).length;
  let checked = 0;
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) checked += (m[1].match(/data-view/gi) ?? []).length;
  if (mentions !== checked) found.push(`${rel}: data-view outside a rule's selector`);
  return found;
}

/** What a file outside view.ts must not contain. `rel` is its path under frontend/. */
function problemsIn(rel: string, text: string): string[] {
  if (rel.endsWith(".css")) return cssProblems(rel, text);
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
      `el.getAttribute("DATA-VIEW")`,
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
      `const v = el.dataset.viewShelf`,
      `const { viewBook } = el.dataset`,
      `const v = el.dataset["viewShelf"]`,
      `el.getAttribute("data-view-shelf")`,
      `localStorage.getItem("ps-view-book")`,
      `rememberLast("shelf", "first")`,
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

  it("a stylesheet may size empty space by the remembered view and do nothing else (positive control)", () => {
    const ok = [
      `:global(html[data-view="member"]) .makeRoom { min-height: 26px; }`,
      `:global(html[data-view="maker"]) .a { display: block; height: 10px; grid-template-columns: 1fr; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr) }`,
      `@media (max-width: 820px) { :global(html[data-view="guest"]) .a { min-height: calc(100dvh - var(--app-tabbar-h, 0px)) !important; } }`,
      `:global(html[data-view="maker"]) .a, :global(html[data-view="member"]) .b { display: none; }`,
      `/* the data-view attribute is set by a script */ .a { color: red; }`,
      `:global(html[data-view-shelf="first"]) .a { display: none; } :global(html[data-view-shelf="saved"]) .a, :global(html[data-view-book="other"]) .b { height: 1px; }`,
      `.a { content: "x"; visibility: hidden; }`,
      `:global(html[data-view-shelf="saved"]) .skStand { --plate-end: var(--plate-end-saved); }`,
    ];
    for (const css of ok) expect(problemsIn("components/x.module.css", css), css).toEqual([]);
    const bad = [
      `:global(html[data-view="maker"]) .a { content: "Add a book"; }`,
      `:global(html[data-view="maker"]) .a { color: red; }`,
      `:global(html[data-view="maker"]) .a { min-height: 1px; visibility: visible; }`,
      `:global(html[data-view="maker"]) .a { opacity: 1; }`,
      `:global(html[data-view="maker"]) .a { background: url(x.png); }`,
      `:global(html[data-view="maker"]) .a { --room: 1px; }`,
      `:global(html[data-view-shelf="saved"]) .a { --plate-end: var(--plate-end-saved); }`,
      `:global(html[data-view-shelf="saved"]) .skStand { --plate-end: var(--plate-end-saved); color: red; }`,
      `html[data-view="maker"] .a { display: block; }`,
      `html[data-view=maker] .a { display: block; }`,
      `[data-view="maker"] .a { display: block; }`,
      `:global([data-view="maker"]) .a { display: block; }`,
      `:global(html[data-view="admin"]) .a { display: block; }`,
      `:global(html[data-view-shelf="all"]) .a { display: block; }`,
      `:global(html[data-view-book="mine"]) .a { display: block; }`,
      `:global(html[data-view-shelf="first"]) .a { opacity: 0; }`,
      `:global(html[data-view="maker"][data-view-shelf="first"]) .a { display: block; }`,
      `:global(html[data-view="maker"]) .a::before { display: block; }`,
      `:global(html[data-view="maker"]) .a a { display: block; }`,
      `:global(html[data-view="maker"]) a { display: block; }`,
      `:global(html[data-view="maker"]) .a .b { display: block; }`,
      `:global(html[data-view="maker"]) { display: block; }`,
      `:global(html[data-view="maker"]) .a, .b { display: block; }`,
      `:global(html[data-view="maker"]) .a:hover { display: block; }`,
      `:global(html[data-view="maker"]) :is(.a, .b) { display: block; }`,
      `@media (max-width: 820px) { :global(html[data-view="maker"]) .a { content: "x"; } }`,
      `.a:has(:global(html[data-view="maker"])) { display: block; }`,
      `@media (data-view) { .a { display: block; } }`,
      `:global(html[ data-view ="maker"]) .a { display: block; }`,
      `html[data-view^="m"] .a { display: block; }`,
      `.a { background: url("ps-view"); }`,
      // attribute names match without regard to case, and a CSS escape names the same character
      `:global(html[DATA-VIEW="maker"]) .a { display: block; content: "x"; }`,
      `:global(html[Data-View="maker"]) .a { display: block; }`,
      `:global(html[data\\-view="maker"]) .a { display: block; content: "x"; }`,
      `:global(html[data\\2d view="maker"]) .a { display: block; content: "x"; }`,
      `:global(html[\\64 ata-view="maker"]) .a { color: red; }`,
      `html[DATA-VIEW=maker] .a { display: block; }`,
      `.a { background: url("PS-VIEW"); }`,
      `.a { background: url("ps\\-view"); }`,
    ];
    for (const css of bad) expect(problemsIn("components/x.module.css", css), css).not.toEqual([]);
  });

  it("the TS and JS side stays as strict as before: a stylesheet's allowance does not reach a script", () => {
    for (const rel of ["components/x.tsx", "lib/x.ts", "app/x.mjs"]) {
      expect(problemsIn(rel, `:global(html[data-view="maker"]) .a { display: block; }`), rel).not.toEqual([]);
      expect(problemsIn(rel, `el.matches('[data-view="maker"]')`), rel).not.toEqual([]);
    }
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
