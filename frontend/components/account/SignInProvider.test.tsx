import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signInUrl, type MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { PENDING_SAVE_KEY, leaveSave, leftSave } from "@/lib/pendingSave";
import { addressed, emptyPage, stage } from "@/lib/testing/stage";
import { GoogleButton } from "./GoogleButton";
import { Modal } from "./Modal";
import { SignInDialog } from "./SignInDialog";
import { HandleDialog } from "./HandleDialog";
import { MAX_NEXT_LENGTH } from "./signin";
import { SignInContext, SignInProvider, type SignInControl } from "./SignInProvider";

const at = vi.hoisted(() => ({ path: "/feed" }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (el: unknown) => el }));
vi.mock("next/navigation", () => ({ usePathname: () => at.path }));

const GUEST: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {} };
const USER = { ...GUEST, user: { id: "u1", handle: "sample", welcomed: true } as MeUser };
const LOADING: MeState = { ...GUEST, status: "loading" };
let heard: Record<string, (e: object) => void>;

/** The page is loaded: the provider with who is here, at an address the browser came to in this way. The return of a sign-in that began with Save has the mark. */
const MARK = "back=save0a1b2c3d";
const RETURN = `?book=b1&page=3&${MARK}`;
let site: ReturnType<typeof addressed>;
function load(me: MeState = LOADING, { path = "/feed", search = "", came = "navigate" } = {}) {
  at.path = path;
  heard = {};
  site = addressed(path + search);
  const page = emptyPage({ window: { ...site, addEventListener: (type: string, run: (e: object) => void) => (heard[type] = run) } });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("performance", { now: () => 0, getEntriesByType: (type: string) => (type === "navigation" ? [{ type: came }] : []) });
  const it = stage(SignInProvider, { children: null }, [[MeContext, me]]);
  return {
    open: (...args: Parameters<SignInControl["open"]>) => {
      (it.all(SignInContext.Provider)[0].props.value as SignInControl).open(...args);
      it.draw();
    },
    dialog: () => it.props(SignInDialog),
    handle: () => it.props(HandleDialog),
    over: () => (it.all(SignInContext.Provider)[0].props.value as SignInControl).over,
    as: (who: MeState) => it.again({ children: null }, [[MeContext, who]]),
    goTo(path: string) {
      at.path = path;
      it.draw();
    },
    draw: it.draw,
  };
}
/** The book that waits, wherever the person is: what is in the storage. */
const waits = () => (JSON.parse(sessionStorage.getItem(PENDING_SAVE_KEY) ?? "{}") as { book?: string }).book ?? null;

beforeEach(() => {
  const kept: Record<string, string> = {};
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v), removeItem: (k: string) => void delete kept[k] });
  return () => vi.unstubAllGlobals();
});

describe("a sign-in that began with Save", () => {
  it("says so, and comes back to the page it was given", () => {
    const it = load(GUEST, { search: "?book=b1&page=1" });
    it.open(null, { next: "/feed?book=b1&page=3", reason: "save" });
    expect(it.dialog()).toMatchObject({ next: expect.stringMatching(/^\/feed\?book=b1&page=3&back=save[0-9a-z]{8}$/), reason: "save" });
  });
  it("has a mark of its own: the address of an earlier one, or of somebody else's, is not its return", () => {
    const next = () => {
      const it = load(GUEST);
      it.open(null, { next: "/feed?book=b1&page=3", reason: "save", onLeave: (mark) => leaveSave("b1", mark, Date.now()) });
      stage(SignInDialog, it.dialog()!, [[MeContext, GUEST]]).props(GoogleButton)!.onClick!();
      return it.dialog()!.next;
    };
    const [old, last] = [next(), next()];
    load(USER, { search: last.slice("/feed".length) });
    expect(waits()).toBe("b1");
    load(USER, { search: old.slice("/feed".length) });
    expect(waits()).toBeNull();
  });
  it("without a page to come back to, it is the address", () => {
    const it = load(GUEST, { search: "?book=b1&page=2" });
    it.open(null, { reason: "save" });
    expect(it.dialog()).toMatchObject({ next: expect.stringMatching(/^\/feed\?book=b1&page=2&back=save[0-9a-z]{8}$/) });
  });
  it("an address that is too long with the mark goes without it: the place counts more, and the save is pressed again", () => {
    const next = `/feed?book=b1&x=${"y".repeat(MAX_NEXT_LENGTH - 16)}`;
    const it = load(GUEST);
    it.open(null, { next, reason: "save" });
    expect(next).toHaveLength(MAX_NEXT_LENGTH);
    expect(it.dialog()!.next).toBe(next);
  });
  it("any other sign-in is as it was", () => {
    const it = load(GUEST, { search: "?book=b1" });
    it.open();
    expect(it.dialog()).toMatchObject({ next: "/feed?book=b1" });
    expect(it.dialog()!.reason).toBeUndefined();
  });
  it("and never takes the mark along: only a press on Save makes one", () => {
    const it = load(LOADING, { search: RETURN });
    it.open();
    expect(it.dialog()!.next).toBe("/feed?book=b1&page=3");
  });
  it("the dialog says Sign in to save, and its link has the page to come back to", () => {
    const html = renderToStaticMarkup(createElement(MeContext.Provider, { value: GUEST }, createElement(SignInDialog, { next: "/feed?book=b1&page=3", reason: "save", onClose: () => {} })));
    expect(html).toMatch(/<h2[^>]*>Sign in to save<\/h2>/);
    expect(html).toContain("Sign in to save manga to your shelf.");
    expect(html).toContain(`href="${signInUrl("/feed?book=b1&page=3")}"`);
    expect(html).toContain('aria-label="Sign in"');
  });
  it("the save is left by the press on Google's button, not before", () => {
    const it = load(GUEST);
    it.open(null, { reason: "save", onLeave: (mark) => leaveSave("b1", mark, Date.now()) });
    expect(waits()).toBeNull();
    const dialog = stage(SignInDialog, it.dialog()!, [[MeContext, GUEST]]);
    dialog.props(GoogleButton)!.onClick!();
    expect(waits()).toBe("b1");
  });
});

describe("the save that waits is dropped", () => {
  beforeEach(() => leaveSave("b1", MARK, Date.now()));

  it("when the dialog is closed", () => {
    const it = load(GUEST);
    it.open(null, { reason: "save" });
    leaveSave("b1", MARK, Date.now());
    stage(SignInDialog, it.dialog()!, [[MeContext, GUEST]]).props(Modal)!.onClose!();
    expect(waits()).toBeNull();
  });
  it.each(["?signin=failed", "?signin=closed", `${RETURN}&signin=failed`])("when the sign-in did not work (%s), before anybody says who this is", (search) => {
    load(LOADING, { search });
    expect(waits()).toBeNull();
    site.later();
    expect(site.location.search).not.toContain("back=save");
  });
  it.each([["/feed", ""], ["/feed", "?book=b1&page=3"], ["/books/b1/read", "?page=8"], ["/", ""]])("when %s%s is opened by itself, whoever is signed in by then: it is not the return from Google", (path, search) => {
    load(USER, { path, search });
    expect(waits()).toBeNull();
  });
  it("when it is older than a sign-in can take, also on its own return", () => {
    leaveSave("b1", MARK, Date.now() - 600_001);
    load(LOADING, { search: RETURN });
    expect(waits()).toBeNull();
    site.later();
    expect(site.location.search).toBe("?book=b1&page=3");
  });
  it("when the server says that nobody is signed in: the sign-in was left half way", () => {
    const it = load(LOADING, { search: RETURN });
    expect(waits()).toBe("b1");
    it.as(GUEST);
    expect(waits()).toBeNull();
    site.later();
    expect(site.location.search).toBe("?book=b1&page=3");
  });
  it("when the person came Back to the page by themselves, whoever is signed in", () => {
    load(USER, { search: RETURN, came: "back_forward" });
    expect(waits()).toBeNull();
    site.later();
    expect(site.location.search).toBe("?book=b1&page=3");
  });
  it("when Back shows the page as it was left, with nothing loaded", () => {
    load(USER, { search: RETURN });
    heard.pageshow({ persisted: false });
    expect(waits()).toBe("b1");
    heard.pageshow({ persisted: true });
    expect(waits()).toBeNull();
  });
  it("when the person goes to another page of the site", () => {
    const it = load(USER, { search: RETURN });
    it.goTo("/feed");
    expect(waits()).toBe("b1");
    it.goTo("/books/b1/read");
    expect(waits()).toBeNull();
  });
});

describe("the save that waits stays", () => {
  it.each(["navigate", "reload"])("for the person who signed in (%s), also while the server does not answer who this is", (came) => {
    leaveSave("b1", MARK, Date.now());
    const it = load(LOADING, { search: RETURN, came });
    it.as({ ...GUEST, status: "offline" });
    it.as(USER);
    expect(waits()).toBe("b1");
    site.later();
    expect(leftSave(Date.now())).toBe("b1");
    expect(site.location.search).toBe(RETURN);
  });
});

describe("a dialog over the page", () => {
  const NEW = { ...USER, user: { ...USER.user, welcomed: false } as MeUser };
  it("is told to the page: the question about the handle, until it has gone", () => {
    const it = load(LOADING);
    expect(it.over()).toBe(false);
    it.as(NEW);
    expect([!!it.handle(), it.over()]).toEqual([true, true]);
    it.as(USER);
    expect(it.over()).toBe(true); // it still leaves, and the page behind it is not live
    expect(it.handle()!.closing).toBe(true);
  });
  it("and the sign-in", () => {
    const it = load(GUEST);
    it.open();
    expect(it.over()).toBe(true);
  });
});
