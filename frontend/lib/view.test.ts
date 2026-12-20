import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { MeUser } from "@/lib/api";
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

  it("only view.ts, me.tsx, api.ts and layout.tsx name the remembered view", () => {
    const frontend = join(dirname(fileURLToPath(import.meta.url)), "..");
    const allowed = new Set(["lib/view.ts", "lib/me.tsx", "lib/api.ts", "app/layout.tsx"]);
    const pattern = /VIEW_KEY|VIEW_SCRIPT|rememberView|forgetView|"ps-view"|dataset\.view|getAttribute\("data-view"\)/;
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name !== "node_modules" && name !== ".next") walk(p);
        } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const rel = p.slice(frontend.length + 1);
          if (!allowed.has(rel) && pattern.test(readFileSync(p, "utf8"))) hits.push(rel);
        }
      }
    };
    for (const d of ["app", "components", "lib"]) walk(join(frontend, d));
    expect(hits).toEqual([]);
  });
});
