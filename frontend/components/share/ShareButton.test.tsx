import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookDetail } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { addressed, elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { Button } from "@/components/ui";
import { ShareButton, canShare } from "./ShareButton";
import type { ShareMenuProps, ShareSubject } from "./ShareMenu";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("@/lib/features", async (original) => ({ FEATURES: { ...(await original<typeof import("@/lib/features")>()).FEATURES, share: true } }));

/** The menu's own file: how often it was asked for, and whether it comes. */
const file = vi.hoisted(() => ({ asked: 0, lost: false, held: null as Promise<void> | null, menu: null as (() => null) | null }));
const Menu = () => null;
vi.mock("./menuFile", () => ({
  loadedMenu: () => file.menu,
  loadMenu: async () => {
    if (file.menu) return;
    file.asked++;
    await file.held;
    if (file.lost) throw new Error("no line");
    file.menu = Menu;
  },
}));

const BOOK: ShareSubject = { id: "b1", title: "Four Tales", author: "", owner_handle: "writer", visibility: "public", mine: true };
let site: ReturnType<typeof addressed>;
let another: object | null;

beforeEach(() => {
  Object.assign(file, { asked: 0, lost: false, held: null, menu: null });
  Object.assign(FEATURES, { share: true });
  another = null;
  site = addressed("/feed");
  vi.stubGlobal("window", emptyPage({ window: site }).window);
  vi.stubGlobal("document", emptyPage({ document: { querySelector: () => another } }).document);
});
afterEach(() => vi.unstubAllGlobals());

function button(props: { book?: ShareSubject; part?: string | null; page?: number; onChange?: () => void } = {}) {
  /** The button's own place on the page: whether what has the focus is in it. */
  const place = { contains: (el: unknown) => el === opener };
  const s = stage(ShareButton, { book: BOOK, part: "e1", ...props }, [], () => place);
  const el = () => s.props(Button)!;
  const opener = { isConnected: true, out: false, closest: () => (opener.out ? {} : null) };
  return {
    ...s,
    el,
    opener,
    press: () => {
      (el().onClick as (e: unknown) => void)({ currentTarget: opener });
      s.draw();
    },
    menu: () => (s.all(Menu)[0] as unknown as ReactElement<ShareMenuProps> | undefined)?.props,
    words: () => elementsWith(s.tree(), "role").filter((e) => e.props.role === "alert").map((e) => e.props.children).join(""),
  };
}

describe("the Share button", () => {
  it("has its name, also where only its picture is shown, and loads nothing by being there", async () => {
    const b = button();
    expect(b.el()).toMatchObject({ accessibleName: "Share", "aria-haspopup": "dialog" });
    await b.settle();
    expect([file.asked, b.menu()]).toEqual([0, undefined]);
  });

  it.each(["onPointerEnter", "onFocus"] as const)("%s loads the menu ahead, and says nothing when that fails", async (sign) => {
    file.lost = true;
    const b = button();
    (b.el()[sign] as (e: unknown) => void)({});
    await b.settle();
    expect([file.asked, b.words(), b.menu()]).toEqual([1, "", undefined]);
  });

  it("a press loads it and opens it with the part and the page that were on the screen at the press", async () => {
    let come = () => {};
    file.held = new Promise((r) => (come = r));
    const b = button({ page: 3 });
    b.press();
    expect([b.el().loading, b.menu()]).toEqual([true, undefined]);
    b.again({ book: BOOK, part: "e1", page: 4 }); // the page is turned while the menu is on its way
    come();
    await b.settle();
    expect(b.el().loading).toBe(false);
    expect(b.menu()).toMatchObject({ book: BOOK, part: "e1", page: 3, returnFocusTo: b.opener, closing: false });
    b.again({ book: BOOK, part: "e2", page: 5 }); // and under the menu, also when a newer part has begun
    expect(b.menu()).toMatchObject({ part: "e1", page: 3 });
  });

  it("once it is loaded a press opens it at once, and each opening is a new menu", async () => {
    const b = button();
    b.press();
    await b.settle();
    const first = b.all(Menu)[0].key;
    b.menu()!.onClose();
    b.draw();
    expect(b.menu()!.closing).toBe(true);
    b.press();
    expect([b.menu()!.closing, b.all(Menu)[0].key === first, file.asked]).toEqual([false, false, 1]);
  });

  it("the menu does not come: words by the button for a while, and the next press tries again", async () => {
    file.lost = true;
    const b = button();
    b.press();
    await b.settle();
    expect([b.menu(), b.el().loading, b.words()]).toEqual([undefined, false, "The share menu could not be loaded. Reload the page and try again."]);
    site.later(6000);
    b.draw();
    expect(b.words()).toBe("");
    file.lost = false;
    b.press();
    await b.settle();
    expect(b.menu()).toBeTruthy();
  });

  it.each([
    ["the card is not the one on the screen any more", (b: ReturnType<typeof button>) => void (b.opener.out = true)],
    ["the button is gone", (b: ReturnType<typeof button>) => void (b.opener.isConnected = false)],
    ["another dialog was opened", () => void (another = {})],
  ])("does not open late, when %s", async (_, meanwhile) => {
    let come = () => {};
    file.held = new Promise((r) => (come = r));
    const b = button();
    b.press();
    meanwhile(b);
    come();
    await b.settle();
    expect(b.menu()).toBeUndefined();
  });
});

describe("the menu while it is open", () => {
  const opened = async (book: ShareSubject = BOOK) => {
    const b = button({ book });
    b.press();
    await b.settle();
    return b;
  };

  it("has the manga as the page has it now, not as it was at the press", async () => {
    const b = await opened();
    b.again({ part: "e1", book: { ...BOOK, visibility: "private" } });
    expect(b.menu()!.book.visibility).toBe("private");
    b.again({ part: "e1", book: { ...BOOK, visibility: "private", turning: "public" } });
    expect(b.menu()!.book.turning).toBe("public");
  });

  it("keeps its own manga when the place of the button goes over to another one, or to none", async () => {
    const b = await opened();
    b.again({ part: "e1", book: { ...BOOK, id: "b2", title: "Another" } });
    expect(b.menu()!.book).toEqual(BOOK);
  });
});

describe("the page turns into another one while the button has the focus (it is not here any more)", () => {
  const go = (has: "the button" | "nothing", then: object | null) => {
    const b = button();
    const main = { hasAttribute: () => true, style: {}, addEventListener: () => undefined, focus: vi.fn(), removeEventListener: () => undefined };
    const body = {};
    Object.assign(document, { body, activeElement: has === "the button" ? b.opener : body, getElementById: () => main });
    b.leave();
    Object.assign(document, { activeElement: then ?? body });
    site.later();
    return main.focus.mock.calls.length;
  };

  it("what stands there now has the focus", () => {
    expect(go("the button", null)).toBe(1);
  });

  it("but not when the button did not have it, or something has taken it already", () => {
    expect([go("nothing", null), go("the button", { its: "words" })]).toEqual([0, 0]);
  });
});

describe("who has a Share button", () => {
  const can = (over: Partial<BookDetail>) => canShare({ visibility: "public", mine: false, ...over });

  it("everybody on a public manga, and the maker on a private one", () => {
    expect([can({}), can({ mine: true }), can({ visibility: "private", mine: true })]).toEqual([true, true, true]);
  });

  it("nobody on a private manga of somebody else (the site owner reads those too), on one with no first page, and on one that was hidden", () => {
    expect([can({ visibility: "private" }), can({ undrawn: true, mine: true }), can({ hidden: true, visibility: "private", mine: true }), canShare(null)]).toEqual([false, false, false, false]);
  });

  it("nobody but the maker while a manga is on its way to private: the site owner's switch, before the server has answered", () => {
    expect([can({ turning: "private" }), can({ turning: "private", mine: true }), can({ turning: "public", visibility: "private", mine: true })]).toEqual([false, true, true]);
  });

  it("nobody while sharing is off", () => {
    Object.assign(FEATURES, { share: false });
    expect([can({}), can({ mine: true })]).toEqual([false, false]);
  });
});
