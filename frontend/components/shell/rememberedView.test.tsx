import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";
import type { UploadFlow } from "@/components/shelf/useUploadFlow";

vi.mock("next/navigation", () => ({ usePathname: () => "/shelf", useRouter: () => ({ push: () => undefined }) }));

import { LandingScreen, MakeArea } from "@/components/landing/LandingScreen";
import { AddBookScreen } from "@/components/shelf/AddBookScreen";
import { ShelfLoading } from "@/components/shelf/ShelfScreen";
import { BookSkeleton } from "@/components/book/BookSkeleton";
import { SettingsScreen } from "@/components/settings/SettingsScreen";
import { FeedLoading } from "@/components/feed/FeedSkeleton";
import { AppShell } from "./AppShell";
import { SideRail } from "./SideRail";
import { TabBar } from "./TabBar";

const frontendRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const USER = { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member" as const, default_visibility: "private" as const, welcomed: true, handle_can_change_on: null };
const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });
const OWNER = ME({ user: { ...USER, name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" }, canMake: true });
const MEMBER = ME({ user: USER });
const GUEST = ME({});
const LOADING = ME({ status: "loading" });
const OFFLINE = ME({ status: "offline" });
const ALL_ME = [LOADING, OFFLINE, GUEST, MEMBER, OWNER];

const FLOW = { phase: { kind: "idle" }, start: async () => undefined, cancel: () => undefined, reset: () => undefined, again: () => undefined, busy: false } as unknown as UploadFlow;
const within = (me: MeState, el: React.ReactElement) => renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, el));

/** Every screen this task changes, as markup, for one answer of /auth/me. */
function screens(me: MeState): Record<string, string> {
  return {
    rail: within(me, createElement(SideRail, { features: FEATURES })),
    tabs: within(me, createElement(TabBar, { features: FEATURES })),
    shell: within(me, createElement(AppShell, { features: FEATURES, children: createElement("main", { id: "main" }, "Body") })),
    make: within(me, createElement(MakeArea, { flow: FLOW })),
    welcome: within(me, createElement(LandingScreen)),
    upload: within(me, createElement(AddBookScreen)),
    shelf: renderToStaticMarkup(createElement(ShelfLoading)),
    bookSkeleton: renderToStaticMarkup(createElement(BookSkeleton)),
    settings: within(me, createElement(SettingsScreen)),
    feed: within(me, createElement(FeedLoading)),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("the remembered view sizes empty space and shows nothing", () => {
  it("with a stored maker view and /auth/me unanswered, no maker control is rendered", () => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "ps-view" ? "maker" : null), setItem: () => undefined, removeItem: () => undefined });
    let scanned = 0;
    for (const me of [LOADING, OFFLINE]) {
      for (const [name, html] of Object.entries(screens(me))) {
        // a screen that rendered nothing would pass every line below: each one must have drawn something to look at
        expect(html, `${name} (${me.status}) rendered nothing`).toMatch(/<[a-z]/);
        scanned++;
        expect(html, `${name} (${me.status})`).not.toContain('href="/upload"');
        expect(html, `${name} (${me.status})`).not.toContain('type="file"');
        expect(html, `${name} (${me.status})`).not.toContain("Make your own manga");
        expect(html, `${name} (${me.status})`).not.toContain("Generate manga");
        // the offline /upload keeps its page title "Add a book" (a heading, not a control); every other screen has no such words here
        if (name !== "upload") expect(html, `${name} (${me.status})`).not.toContain("Add a book");
      }
    }
    expect(scanned, "screens looked at").toBe(2 * Object.keys(screens(LOADING)).length);
  });
});

// ---------------------------------------------------------------------------------------------
// A rule that sizes by the remembered view may only ever reach a box with nothing in it.
// ---------------------------------------------------------------------------------------------

/** The local classes that a `:global(html[data-view...=...]) .name` rule in any stylesheet targets. */
function targetedClasses(): string[] {
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        if (name !== "node_modules" && name !== ".next") walk(p);
      } else if (name.endsWith(".css")) {
        const css = readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
        for (const m of css.matchAll(/data-view(?:-shelf|-book)?="[a-z]+"\]\)\s+\.([A-Za-z0-9]+)/gi)) found.add(m[1]);
      }
    }
  };
  for (const d of ["app", "components"]) walk(join(frontendRoot, d));
  return [...found].sort();
}

interface El {
  tag: string;
  attrs: string;
  children: El[];
}
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** A small reader for the markup React writes (well formed, no scripts): enough to walk elements and their descendants. */
function parse(html: string): El {
  const root: El = { tag: "#root", attrs: "", children: [] };
  const stack = [root];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|[^>"])*)>/g)) {
    const [, close, tag, rest] = m;
    const name = tag.toLowerCase();
    if (close) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const el: El = { tag: name, attrs: rest, children: [] };
    stack[stack.length - 1].children.push(el);
    if (!VOID.has(name) && !rest.endsWith("/")) stack.push(el);
  }
  return root;
}
function* walkEls(el: El): Generator<El> {
  for (const c of el.children) {
    yield c;
    yield* walkEls(c);
  }
}
const classesOf = (el: El): string[] => (/\sclass="([^"]*)"/.exec(" " + el.attrs)?.[1] ?? "").split(/\s+/).map((t) => /^_(.+)_[0-9a-f]{6}$/.exec(t)?.[1] ?? t);
const CONTROLS = new Set(["a", "button", "input", "select", "textarea"]);

describe("an element that a view rule sizes holds nothing to press", () => {
  it("the stylesheets have view rules for these screens (so the check below is not empty)", () => {
    expect(targetedClasses()).toEqual(expect.arrayContaining(["makeSlot", "makeRoom", "makeRoomZone", "footRoom", "skelBox", "skelZone", "addRoom", "sideSlot", "sampleRoom", "skTop", "skCard", "skelStrip", "skelLede"]));
  });

  it("but for the loading shelf's stand, where only the lamp's place follows (lib/view.test.ts, LAMP_PLACE): the lamp is the one control on it", () => {
    const stands = [...walkEls(parse(screens(LOADING).shelf))].filter((el) => classesOf(el).includes("skStand"));
    expect(stands).toHaveLength(1);
    const controls = [...walkEls(stands[0])].filter((d) => CONTROLS.has(d.tag));
    expect(controls).toHaveLength(1);
    expect(controls[0].attrs).toContain("data-lamp");
  });

  it("every element carrying such a class is aria-hidden or a data-reserve, and has no link, button or input inside it", () => {
    const targeted = new Set(targetedClasses().filter((c) => c !== "skStand"));
    expect(targeted.size, "classes a view rule targets").toBeGreaterThan(0);
    const seen = new Set<string>();
    let checked = 0;
    for (const me of ALL_ME) {
      for (const [name, html] of Object.entries(screens(me))) {
        for (const el of walkEls(parse(html))) {
          const hit = classesOf(el).filter((c) => targeted.has(c));
          if (!hit.length) continue;
          hit.forEach((c) => seen.add(c));
          checked++;
          const where = `${name} (${me.status}${me.user ? ", signed in" : ""}) .${hit.join(" .")}`;
          expect(/\saria-hidden="true"/.test(" " + el.attrs) || /\sdata-reserve(=|\s|$)/.test(" " + el.attrs), `${where} is not aria-hidden or a data-reserve`).toBe(true);
          expect([...walkEls(el)].filter((d) => CONTROLS.has(d.tag)).map((d) => d.tag), `${where} holds a control`).toEqual([]);
          expect(CONTROLS.has(el.tag), `${where} is itself a control`).toBe(false);
        }
      }
    }
    // a run that found no such element proved nothing
    expect(checked, "elements a view rule sizes, looked at").toBeGreaterThan(0);
    // each targeted class is on a box in at least one state: a rule for a class nothing carries would be dead
    expect([...targeted].filter((c) => !seen.has(c)), "classes a view rule targets that no screen renders").toEqual([]);
  });
});
