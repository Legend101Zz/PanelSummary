import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignInContext, type SignInFor } from "@/components/account/SignInProvider";
import { Button, Starburst } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { PENDING_SAVE_KEY } from "@/lib/pendingSave";
import { addressed, stage } from "@/lib/testing/stage";
import { feedHref } from "./feedLogic";
import { SaveButton, type SaveButtonProps } from "./SaveButton";

const server = vi.hoisted(() => ({
  /** What the server holds, by book. */
  has: {} as Record<string, boolean>,
  asked: [] as string[],
  /** The requests that wait for `answer`. */
  out: [] as { book: string; saved: boolean; answer: (error?: unknown, saved?: boolean) => void }[],
  book: (async () => undefined) as (id: string) => Promise<unknown>,
  hints: { reduced: false },
}));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/hooks", async (original) => ({ ...(await original<typeof import("@/lib/hooks")>()), useReducedMotion: () => server.hints.reduced }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  saveBook: (book: string, saved: boolean) => {
    server.asked.push(`${book}:${saved}`);
    return new Promise((yes, no) => server.out.push({ book, saved, answer: (error, has = saved) => (error ? no(error) : ((server.has[book] = has), yes({ saved: has }))) }));
  },
  getBook: (id: string) => (server.asked.push(`look:${id}`), server.book(id)),
}));

const USER = { id: "u1", name: "Sample", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null } as const;
const refresh = vi.fn(async () => undefined);
const ME: MeState = { status: "ready", user: USER, signup: "open", google: true, canMake: false, making: "owner", canDelete: true, refresh };
const GUEST: MeState = { ...ME, user: null, canDelete: false };
const open = vi.fn<(from?: HTMLElement | null, why?: SignInFor) => void>();

const lost = () => new ApiError("no answer", 0);
const refused = (status: number) => new ApiError("no", status);
let kept: Record<string, string>;
let nth = 0;
let site: ReturnType<typeof addressed>;
beforeEach(() => {
  kept = {};
  nth += 1;
  Object.assign(server, { has: {}, asked: [], out: [], book: async (id: string) => ({ id, saved: server.has[id] ?? false }), hints: { reduced: false } });
  refresh.mockClear();
  open.mockClear();
  // back from Google; what waits is looked at only here (lib/pendingSave.test.ts)
  vi.stubGlobal("window", (site = addressed("/feed?book=b1&page=3&back=save0a1b2c3d")));
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v), removeItem: (k: string) => void delete kept[k] });
  return () => vi.unstubAllGlobals();
});

const html = (over: Partial<SaveButtonProps> = {}) => renderToStaticMarkup(createElement(SaveButton, { bookId: "b1", saved: false, mine: false, bookHref: "/books/b1", onChange: () => {}, ...over }));

/** The button with a parent that keeps what it says. A new book for each test: one that is still asked about would hold the next one back. */
function used(over: Partial<SaveButtonProps> = {}, me: MeState = ME, control = { open, over: false }) {
  const bookId = over.bookId ?? `book${nth}`;
  const heard: boolean[] = [];
  let props: SaveButtonProps = {
    bookId,
    saved: false,
    mine: false,
    bookHref: `/books/${bookId}`,
    ...over,
    onChange: (saved) => {
      heard.push(saved);
      props = { ...props, saved };
    },
  };
  server.has[bookId] = props.saved;
  const it = stage(SaveButton, props, [[MeContext, me], [SignInContext, control]], () => ({ querySelector: () => "the button" }));
  const button = () => it.props(Button)!;
  const words = () => JSON.stringify(it.tree());
  return {
    bookId,
    heard,
    button,
    props: () => props,
    pressed: () => button()["aria-pressed"],
    reads: () => it.all("span").flatMap((s) => (["Save", "Saved"].includes(s.props.children as string) && s.props["data-off"] === undefined ? [s.props.children] : [])).join(),
    /** The page takes the button away. */
    leave: () => it.leave(),
    dialogOver: (over: boolean) => it.again(props, [[SignInContext, { open, over }]]),
    press: () => {
      button().onClick!({ currentTarget: "the button" } as never);
      it.again(props);
    },
    /** The server answers the oldest request that waits. */
    async answer(error?: unknown) {
      server.out.shift()!.answer(error);
      await it.settle();
      it.again(props);
    },
    async settle() {
      await it.settle();
      it.again(props);
    },
    says: () => (it.all("p").find((p) => p.props.role === "status")?.props.children ?? "") as string,
    problem: () => (it.all("p").find((p) => p.props.role === "alert")?.props.children ?? "") as string,
    burst: () => it.all(Starburst).length,
    again: (over: Partial<SaveButtonProps>, me?: MeState) => it.again((props = { ...props, ...over }), me ? [[MeContext, me]] : []),
    words,
  };
}
const leave = (bookId: string, at = Date.now()) => (kept[PENDING_SAVE_KEY] = JSON.stringify({ book: bookId, at, mark: "back=save0a1b2c3d" }));

describe("SaveButton", () => {
  it("says Save, or Saved, and whether it is pressed", () => {
    expect(html()).toMatch(/<button[^>]*aria-pressed="false"/);
    expect(html({ saved: true })).toMatch(/<button[^>]*aria-pressed="true"/);
  });

  it("holds the room of both words, and only the one that counts is there to read", () => {
    const shown = (out: string) => [...out.matchAll(/<span( data-off="")?>(Saved?)<\/span>/g)].map((m) => [m[2], !m[1]]);
    expect(shown(html())).toEqual([["Save", true], ["Saved", false]]);
    expect(shown(html({ saved: true }))).toEqual([["Save", false], ["Saved", true]]);
  });

  it("is a link to the book page on the person's own manga: it is on their shelf already", () => {
    const own = html({ mine: true });
    expect(own).toMatch(/<a [^>]*href="\/books\/b1"[^>]*>.*Book page/);
    expect(own).not.toMatch(/<button|Save/);
  });

  it("changes at once, and says that it is saved when the server says so", async () => {
    const it = used();
    it.press();
    expect(it.pressed()).toBe(true);
    expect(server.asked).toEqual([`${it.bookId}:true`]);
    expect([it.says(), it.burst()]).toEqual(["", 0]);
    await it.answer();
    expect(it.pressed()).toBe(true);
    expect([it.says(), it.burst(), it.problem()]).toEqual(["Saved to your shelf.", 1, ""]);
  });

  it("a yes that says the opposite is a refusal, and is not asked for again", async () => {
    const it = used();
    it.press();
    server.out.shift()!.answer(undefined, false);
    await it.settle();
    expect(server.asked).toEqual([`${it.bookId}:true`]);
    expect([it.pressed(), it.problem()]).toEqual([false, "Saving did not work. Try again."]);
  });

  it("takes it off again, with no burst", async () => {
    const it = used({ saved: true });
    it.press();
    expect(it.pressed()).toBe(false);
    await it.answer();
    expect(server.asked).toEqual([`${it.bookId}:false`]);
    expect([it.says(), it.burst()]).toEqual(["Removed from your shelf.", 0]);
  });

  it("has no burst with reduced motion", async () => {
    server.hints.reduced = true;
    const it = used();
    it.press();
    await it.answer();
    expect([it.says(), it.burst()]).toEqual(["Saved to your shelf.", 0]);
  });

  it.each([403, 404, 409, 429])("goes back when the server refuses (%i), says so, and asks who this is", async (status) => {
    const it = used();
    it.press();
    await it.answer(refused(status));
    expect(it.pressed()).toBe(false);
    expect([it.problem(), it.says(), it.burst()]).toEqual(["Saving did not work. Try again.", "", 0]);
    expect(server.asked).toEqual([`${it.bookId}:true`]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("the words of a refusal go after six seconds", async () => {
    const it = used();
    it.press();
    await it.answer(refused(404));
    site.later(5999);
    await it.settle();
    expect(it.problem()).toBe("Saving did not work. Try again.");
    site.later(6000);
    await it.settle();
    expect(it.problem()).toBe("");
  });

  it("the link to their own book page is not fetched before it is pressed", () => {
    const own = used({ mine: true, bookHref: "/books/b1" });
    expect(own.button()).toMatchObject({ href: "/books/b1", prefetch: false });
  });

  it("the words of an earlier press go with the next one", async () => {
    const it = used();
    it.press();
    await it.answer(refused(404));
    it.press();
    expect(it.problem()).toBe("");
    await it.answer();
    expect(it.says()).toBe("Saved to your shelf.");
    it.press();
    expect([it.says(), it.burst()]).toEqual(["", 0]);
  });
});

describe("fast presses", () => {
  it("send one request at a time and end in the last press", async () => {
    const it = used();
    it.press();
    it.press();
    expect(it.pressed()).toBe(false);
    expect(server.asked).toEqual([`${it.bookId}:true`]);
    await it.answer();
    expect(it.pressed()).toBe(false);
    expect(server.asked).toEqual([`${it.bookId}:true`, `${it.bookId}:false`]);
    expect([it.says(), it.burst()]).toEqual(["", 0]);
    await it.answer();
    expect([it.pressed(), server.has[it.bookId], it.says()]).toEqual([false, false, "Removed from your shelf."]);
  });

  it("send nothing more when the last press wants what the server has", async () => {
    const it = used();
    it.press();
    it.press();
    it.press();
    await it.answer();
    expect(server.asked).toEqual([`${it.bookId}:true`]);
    expect([it.pressed(), server.has[it.bookId], it.says(), it.burst()]).toEqual([true, true, "Saved to your shelf.", 1]);
  });

  it("a refusal of what is not wanted any more is not told", async () => {
    const it = used();
    it.press();
    it.press();
    await it.answer(refused(404));
    expect(server.asked).toEqual([`${it.bookId}:true`]);
    expect([it.pressed(), it.problem()]).toEqual([false, ""]);
  });

  it("a card that left and came back waits for the request that is still out", async () => {
    const before = used();
    before.press();
    const it = used({ bookId: before.bookId, saved: true });
    it.press();
    expect(server.asked).toEqual([`${it.bookId}:true`]);
    await it.answer();
    await it.answer();
    expect(server.asked).toEqual([`${it.bookId}:true`, `${it.bookId}:false`]);
    expect([it.pressed(), server.has[it.bookId]]).toEqual([false, false]);
  });

  it("two books do not wait for each other", () => {
    const one = used({ bookId: "one" });
    const two = used({ bookId: "two" });
    one.press();
    two.press();
    expect(server.asked).toEqual(["one:true", "two:true"]);
  });
});

describe("an answer that was lost", () => {
  it.each([["no answer", lost()], ["an error of the server", refused(502)], ["anything else", new Error("?")]])("(%s) asks the server what it has: it was saved", async (_, error) => {
    const it = used();
    it.press();
    server.has[it.bookId] = true;
    await it.answer(error);
    expect(server.asked).toEqual([`${it.bookId}:true`, `look:${it.bookId}`]);
    expect([it.pressed(), it.says(), it.problem()]).toEqual([true, "Saved to your shelf.", ""]);
  });

  it("it was not saved: back, and the words of a refusal", async () => {
    const it = used();
    it.press();
    await it.answer(lost());
    expect([it.pressed(), it.says(), it.problem()]).toEqual([false, "", "Saving did not work. Try again."]);
  });

  it("nobody can say: back to what was known, and it does not claim that it did not work", async () => {
    server.book = async () => {
      throw lost();
    };
    for (const saved of [false, true]) {
      const it = used({ saved, bookId: `unclear${saved}` });
      it.press();
      await it.answer(lost());
      expect([it.pressed(), it.says(), it.problem(), it.burst()]).toEqual([saved, "", "We could not tell if this worked. Try again.", 0]);
    }
  });

  it("and another press since: the server is told what is wanted now, whatever it has", async () => {
    server.book = async () => {
      throw lost();
    };
    const it = used();
    it.press();
    it.press();
    await it.answer(lost());
    expect(server.asked).toEqual([`${it.bookId}:true`, `look:${it.bookId}`, `${it.bookId}:false`]);
    await it.answer();
    expect([it.pressed(), server.has[it.bookId], it.problem()]).toEqual([false, false, ""]);
  });
});

describe("a guest", () => {
  it("is asked to sign in, and comes back to this card and this page", () => {
    const next = feedHref("b2", 3);
    const it = used({ bookId: "b2", next }, GUEST);
    it.press();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]).toEqual(["the button", { next, reason: "save", onLeave: expect.any(Function) }]);
    expect([it.pressed(), server.asked, it.heard]).toEqual([false, [], []]);
  });

  it("never sees Saved, also when the list was asked for while somebody was signed in: the press signs in, and takes nothing off", () => {
    const it = used({ saved: true });
    expect([it.reads(), it.pressed()]).toEqual(["Saved", true]);
    it.again({}, GUEST);
    expect([it.reads(), it.pressed()]).toEqual(["Save", false]);
    it.press();
    expect(open.mock.calls[0][1]).toMatchObject({ reason: "save" });
    expect([server.asked, it.heard]).toEqual([[], []]);
  });

  it("who presses before anybody has said who this is, is asked to sign in as soon as it is known, and nothing fails", async () => {
    const it = used({}, { ...GUEST, status: "loading" });
    it.press();
    it.press();
    expect([open.mock.calls.length, server.asked, it.reads()]).toEqual([0, [], "Save"]);
    it.again({}, GUEST);
    await it.settle();
    expect(open.mock.calls.map(([from, why]) => [from, why!.reason])).toEqual([["the button", "save"]]);
    expect([server.asked, it.problem()]).toEqual([[], ""]);
    // once: not again when the server is lost and comes back
    it.again({}, { ...GUEST, status: "offline" });
    it.again({}, GUEST);
    await it.settle();
    expect([open.mock.calls.length, server.asked]).toEqual([1, []]);
  });

  it("and a member's early press is done as soon as it is known", async () => {
    const it = used({}, { ...GUEST, status: "loading" });
    it.press();
    it.again({}, ME);
    await it.settle();
    expect([server.asked, it.reads()]).toEqual([[`${it.bookId}:true`], "Saved"]);
    await it.answer();
    expect([it.says(), open.mock.calls.length]).toEqual(["Saved to your shelf.", 0]);
  });

  it("leaves the save only when they go on to Google", () => {
    const it = used({}, GUEST);
    it.press();
    expect(kept).toEqual({});
    open.mock.calls[0][1]!.onLeave!("back=save0a1b2c3d");
    expect(JSON.parse(kept[PENDING_SAVE_KEY])).toEqual({ book: it.bookId, at: expect.any(Number), mark: "back=save0a1b2c3d" });
  });
});

describe("back from the sign-in", () => {
  it("the save is done once, and it is told as any other", async () => {
    leave("back1");
    const it = used({ bookId: "back1" }, { ...GUEST, status: "loading" });
    expect(server.asked).toEqual([]);
    expect(Object.keys(kept)).toEqual([PENDING_SAVE_KEY]);
    it.again({}, ME);
    await it.settle();
    expect(it.pressed()).toBe(true);
    expect(server.asked).toEqual(["back1:true"]);
    expect(kept).toEqual({});
    await it.answer();
    expect([it.says(), it.burst()]).toEqual(["Saved to your shelf.", 1]);
    // taken off again, and the card is drawn anew: it does not come back by itself
    it.press();
    await it.answer();
    used({ bookId: "back1" });
    expect(server.asked).toEqual(["back1:true", "back1:false"]);
  });

  it("not while the server does not say who this is, and not for a guest", () => {
    leave("back2");
    for (const status of ["loading", "offline"] as const) used({ bookId: "back2" }, { ...GUEST, status });
    used({ bookId: "back2" }, GUEST);
    expect(server.asked).toEqual([]);
  });

  it("a press while the server does not say who this is ends what waited: taken off again, it does not come back when that is known", async () => {
    leave("back9");
    const it = used({ bookId: "back9" }, { ...ME, status: "offline", user: null });
    it.press();
    expect(kept).toEqual({});
    await it.answer();
    it.press();
    await it.answer();
    site.later(0);
    expect(site.location.search).toBe("?book=b1&page=3");
    it.again({}, ME);
    await it.settle();
    expect([server.asked, it.pressed()]).toEqual([["back9:true", "back9:false"], false]);
  });

  it("not by a card that only waits beside the one on the screen: that one decides", async () => {
    leave("back3");
    const it = used({ bookId: "back3", current: false });
    expect(server.asked).toEqual([]);
    expect(Object.keys(kept)).toEqual([PENDING_SAVE_KEY]);
    it.again({ current: true });
    await it.settle();
    expect(server.asked).toEqual(["back3:true"]);
  });

  it("another book is on the screen: nothing is saved, now or later", () => {
    leave("back4");
    used({ bookId: "other" });
    used({ bookId: "back4" });
    expect(server.asked).toEqual([]);
    expect(kept).toEqual({});
  });

  it("too late, saved already, or their own: nothing is sent", () => {
    leave("back5", Date.now() - 600_001);
    used({ bookId: "back5" });
    leave("back5");
    used({ bookId: "back5", saved: true });
    leave("back5");
    used({ bookId: "back5", mine: true });
    expect(server.asked).toEqual([]);
    expect(kept).toEqual({});
  });
});

describe("the session has ended (401)", () => {
  it("goes back and asks to sign in, once it is known that nobody is here, in place of the words of a refusal", async () => {
    let known = () => {};
    refresh.mockImplementationOnce(() => new Promise((r) => (known = () => r(undefined))));
    const next = feedHref("b7", 2);
    const it = used({ bookId: "b7", next });
    it.press();
    await it.answer(refused(401));
    expect([it.pressed(), it.problem(), it.says(), refresh.mock.calls.length, open.mock.calls.length]).toEqual([false, "", "", 1, 0]);
    known();
    await it.settle();
    expect(open.mock.calls).toEqual([["the button", { next, reason: "save", onLeave: expect.any(Function) }]]);
    expect(kept).toEqual({});
  });
  it("who wanted to take it off signs in too, and nothing is saved for whoever comes back", async () => {
    const next = feedHref("b8", 2);
    const it = used({ bookId: "b8", next, saved: true });
    it.press();
    await it.answer(refused(401));
    await it.settle();
    expect(open.mock.calls).toEqual([["the button", { next }]]);
    expect(it.pressed()).toBe(true);
  });
  it("not over another page: the button is gone by then", async () => {
    const it = used();
    it.press();
    it.leave();
    await it.answer(refused(401));
    expect(open).not.toHaveBeenCalled();
    expect(it.heard).toEqual([true, false]);
  });
});

describe("a dialog lies over the page", () => {
  it("the question about the handle, at the very first sign-in: it is said and shown when that has gone", async () => {
    leave("first");
    const it = used({ bookId: "first" }, ME, { open, over: true });
    await it.settle();
    await it.answer();
    site.later();
    await it.settle();
    expect([it.pressed(), it.says(), it.burst()]).toEqual([true, "", 0]);
    it.dialogOver(false);
    expect([it.says(), it.burst()]).toEqual(["Saved to your shelf.", 1]);
    site.later(6000);
    await it.settle();
    expect([it.says(), it.burst()]).toEqual(["", 0]);
  });
});

describe("a button that comes while its book is still asked about", () => {
  it("shows what the last press wants, and hears how it ends", async () => {
    const feed = used();
    feed.press();
    feed.leave();
    const fin = used({ bookId: feed.bookId, saved: false });
    await fin.settle();
    expect([fin.pressed(), fin.heard, server.asked]).toEqual([true, [true], [`${feed.bookId}:true`]]);
    await fin.answer();
    expect([fin.pressed(), fin.says(), fin.burst(), feed.heard]).toEqual([true, "Saved to your shelf.", 1, [true]]);
  });
  it("also that it was refused", async () => {
    const feed = used();
    feed.press();
    const fin = used({ bookId: feed.bookId, saved: false });
    await fin.settle();
    await fin.answer(refused(404));
    expect([fin.pressed(), fin.problem()]).toEqual([false, "Saving did not work. Try again."]);
  });
  it("and says nothing by itself when nothing is under way", async () => {
    const it = used({ saved: true });
    await it.settle();
    expect([it.heard, server.asked]).toEqual([[], []]);
  });
});
