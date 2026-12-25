import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeUser } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { KeepPrivate, type KeepPrivateProps } from "@/components/book/KeepPrivate";
import { ShareButton, type ShareButtonProps } from "@/components/share/ShareButton";
import { SAVED_ROW } from "@/lib/words";
import { PickedVolume, type PickedVolumeProps } from "./PickedVolume";
import type { ShelfBook } from "./spine";

// Share on a picked-up volume, what its Keep private knows of a secret link, and the keys while the menu is open over it.
const server = vi.hoisted(() => ({ asked: [] as string[], hasLink: false, held: null as Promise<void> | null, lost: false }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/features", async (original) => ({ FEATURES: { ...(await original<typeof import("@/lib/features")>()).FEATURES, share: true } }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async (id: string) => {
    server.asked.push(id);
    const { hasLink, lost } = server;
    await server.held;
    if (lost) throw new Error("no line");
    return { id, hasLink };
  },
  loadPage: async () => ({ status: "pending" }),
}));

const ME: MeState = { status: "ready", user: { id: "u1", role: "member" } as MeUser, signup: "open", google: true, canMake: true, making: "open", canDelete: false, refresh: async () => {} };
const book = (status: string, over: object = {}) =>
  ({
    id: "prince", title: "Two Tales", author: "Oscar Wilde", status: "parsed", error: null, page_count: 40, word_count: 9000, section_count: 2, created_at: "2026-12-18T00:00:00Z", feed_edition_id: "e1",
    owner_handle: "sample", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true,
    latest_edition: { id: "e1", status, page_total: 10, pages_accepted: 4, page_one_ready: true, provider_stop: { code: "PROVIDER_LIMIT" } }, ...over,
  }) as unknown as ShelfBook;

let keys: ((e: unknown) => void)[];
let menuIsOpen: boolean;
beforeEach(() => {
  Object.assign(FEATURES, { share: true });
  Object.assign(server, { asked: [], hasLink: false, held: null, lost: false });
  keys = [];
  menuIsOpen = false;
  const page = emptyPage({
    document: {
      addEventListener: (name: string, run: (e: unknown) => void) => void (name === "keydown" && keys.push(run)),
      removeEventListener: () => undefined,
      querySelector: (what: string) => (menuIsOpen && what.includes("data-account-modal") ? {} : null),
      querySelectorAll: () => [],
    },
  });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("CSS", { escape: (x: string) => x });
  return () => vi.unstubAllGlobals();
});

async function pick(b: ShelfBook, over: Partial<PickedVolumeProps> = {}) {
  const dialog = { focus: vi.fn(), contains: () => false, querySelector: () => null };
  const closed = vi.fn();
  const props: PickedVolumeProps = { book: b, spineEl: { closest: () => null, isConnected: false } as unknown as HTMLElement, onClose: closed, ...over };
  const s = stage(PickedVolume, props, [[MeContext, ME]], () => dialog);
  await s.settle();
  const actions = () => {
    const row = s.all("div").find((d) => d.props["data-actions"] !== undefined)!.props.children as unknown[];
    return row.flat().filter((e) => e && typeof e === "object") as ReactElement<{ children: unknown }>[];
  };
  return {
    ...s,
    given: props,
    closed,
    share: () => (s.all(ShareButton)[0] as unknown as ReactElement<ShareButtonProps> | undefined)?.props,
    names: () => actions().map((e) => (e.type === ShareButton ? "Share" : String(e.props.children))),
    keep: () => s.props(KeepPrivate) as KeepPrivateProps | undefined,
  };
}

describe("Share on a picked-up volume", () => {
  it("is of the whole manga, after what the volume is picked up for", async () => {
    const done = await pick(book("complete"));
    expect(done.share()).toMatchObject({ part: "e1", book: { id: "prince", title: "Two Tales", visibility: "public" } });
    expect(done.share()!.page).toBeUndefined();
    expect(done.names().at(-1)).toBe("Share");
    // never where Resume drawing is, or was: that is the first one, and what it reads stays between them
    const stopped = await pick(book("failed", { visibility: "private" }));
    expect(stopped.names()).toEqual(["Resume drawing", "Read the drawn pages", "Share"]);
  });

  it("names the newest part once its first page is drawn, and until then the one that others see: a link that was sent stays what it was", async () => {
    const newest = (status: string, page_one_ready?: boolean) => ({ latest_edition: { id: "e2", status, page_total: 10, pages_accepted: page_one_ready ? 1 : 0, page_one_ready } });
    const named = async (over: object) => (await pick(book("drawing", over))).share()!.part;
    for (const without of [newest("queued"), newest("drawing", false), newest("failed"), newest("cancelled", false), newest("awaiting_plan_review")]) {
      expect(await named(without), without.latest_edition.status).toBe("e1");
    }
    expect(await named({ ...newest("failed"), feed_edition_id: null })).toBeNull();
    // finished: the list has it in the feed. While it is drawn, its first page can be there before the list knows it
    expect(await named({ ...newest("complete"), feed_edition_id: "e2" })).toBe("e2");
    expect(await named(newest("drawing", true))).toBe("e2");
  });

  it("has both titles from the list: the maker's and the one that others read", async () => {
    const s = await pick(book("complete", { title: "divorce papers final", title_for_others: "Untitled book" }));
    expect(s.share()!.book).toMatchObject({ title: "divorce papers final", title_for_others: "Untitled book", can_edit: true });
  });

  it("of a saved manga it stands before Remove from shelf, which stays the last", async () => {
    const s = await pick(book("complete", { mine: false, can_edit: false, can_make: false, owner_handle: "writer", saved: true }));
    expect(s.names()).toEqual(["Read", "Book page", "Share", SAVED_ROW.remove]);
  });

  it("none on a volume with no first page, on one that was hidden, and while sharing is off", async () => {
    expect((await pick(book("failed", { undrawn: true }))).share()).toBeUndefined();
    expect((await pick(book("complete", { hidden: true, visibility: "private" }))).share()).toBeUndefined();
    Object.assign(FEATURES, { share: false });
    const off = await pick(book("complete"));
    expect(off.share()).toBeUndefined();
  });
});

describe("Keep private on the volume, and Share beside it", () => {
  const seen = (s: Awaited<ReturnType<typeof pick>>) => [s.share()!.book.visibility, s.share()!.book.turning];

  it("Share knows the press at once, and the answer before the shelf's list has it", async () => {
    const s = await pick(book("complete"), { onVisibility: vi.fn() });
    s.keep()!.onTurning!("private");
    s.draw();
    expect(seen(s)).toEqual(["public", "private"]);
    s.keep()!.onChanged!("private");
    s.keep()!.onTurning!(undefined);
    s.draw();
    expect([seen(s), s.keep()!.book.visibility]).toEqual([["private", undefined], "public"]); // the switch itself waits for the list, as before
    s.again({ ...s.given, book: book("complete", { visibility: "private" }) });
    expect(seen(s)).toEqual(["private", undefined]);
    s.again({ ...s.given, book: book("complete") }); // in another tab, later
    expect(seen(s)).toEqual(["public", undefined]);
  });

  it("the save was lost, a look still finds it public, and then it comes true: Share follows the list", async () => {
    const s = await pick(book("complete"), { onVisibility: vi.fn() });
    s.keep()!.onTurning!("private");
    s.keep()!.onChanged!("public"); // what the look after the lost answer found
    s.keep()!.onTurning!(undefined);
    s.draw();
    expect(seen(s)).toEqual(["public", undefined]);
    s.again({ ...s.given, book: book("complete", { visibility: "private" }) });
    expect(seen(s)).toEqual(["private", undefined]);
  });

  it("the site owner makes a member's manga private: Share goes, and its place stays", async () => {
    const theirs = { mine: false, can_make: false, owner_handle: "writer", saved: true };
    const s = await pick(book("complete", theirs), { onVisibility: vi.fn() });
    const shown = () => !/unseen/.test(String(s.share()!.className));
    expect(shown()).toBe(true);
    s.keep()!.onTurning!("private");
    s.draw();
    expect(shown()).toBe(false);
    s.keep()!.onTurning!(undefined); // refused
    s.draw();
    expect(shown()).toBe(true);
  });
});

describe("the secret link of a picked-up volume", () => {
  it("is in no list: its own volume asks for it, for the words beside Keep private", async () => {
    server.hasLink = true;
    const s = await pick(book("complete", { visibility: "private" }));
    expect([server.asked, s.keep()!.book.hasLink]).toEqual([["prince"], true]);
  });

  it("is not known before the answer, and stays so when none comes: the words beside Keep private promise nobody that they are alone", async () => {
    server.hasLink = true;
    let come = () => {};
    server.held = new Promise((r) => (come = r));
    const s = await pick(book("complete", { visibility: "private" }));
    expect(s.keep()!.book.hasLink).toBeUndefined();
    come();
    await s.settle();
    expect(s.keep()!.book.hasLink).toBe(true);
    server.lost = true;
    const t = await pick(book("complete", { visibility: "private" }));
    expect(t.keep()!.book.hasLink).toBeUndefined();
  });

  it("is not known any more when the look after the menu fails: a link may have been made there", async () => {
    const s = await pick(book("complete", { visibility: "private" }), { onVisibility: vi.fn() });
    expect(s.keep()!.book.hasLink).toBe(false);
    server.lost = true;
    s.share()!.onChange!();
    s.draw();
    expect(s.keep()!.book.hasLink).toBeUndefined();
    await s.settle();
    expect(s.keep()!.book.hasLink).toBeUndefined();
  });

  it("nobody asks about somebody else's, about a hidden one, or while sharing is off", async () => {
    await pick(book("complete", { mine: false, can_edit: false, can_make: false }));
    await pick(book("complete", { hidden: true, visibility: "private" }));
    Object.assign(FEATURES, { share: false });
    expect((await pick(book("complete"))).keep()!.book.hasLink).toBe(false); // no link opens anything then: that is known
    expect(server.asked).toEqual([]);
  });

  it("is asked for again after the menu made or ended one, and the shelf looks too", async () => {
    const looked = vi.fn();
    const s = await pick(book("complete", { visibility: "private" }), { onVisibility: looked });
    server.hasLink = true;
    s.share()!.onChange!();
    await s.settle();
    expect([s.keep()!.book.hasLink, looked.mock.calls.length]).toEqual([true, 1]);
  });

  it("has ended with the switch to private, also when an answer from before comes after it", async () => {
    server.hasLink = true;
    const s = await pick(book("complete"), { onVisibility: vi.fn() });
    let come = () => {};
    server.held = new Promise((r) => (come = r));
    s.share()!.onChange!();
    s.keep()!.onChanged!("private");
    s.draw();
    expect(s.keep()!.book.hasLink).toBe(false);
    come();
    await s.settle();
    expect(s.keep()!.book.hasLink).toBe(false);
    expect(s.given.onVisibility).toHaveBeenCalledTimes(2);
  });
});

describe("while the menu is open over the volume", () => {
  const escape = () => ({ key: "Escape", defaultPrevented: false, preventDefault: vi.fn() });

  it("Escape closes the menu, not the volume under it", async () => {
    const s = await pick(book("complete"));
    menuIsOpen = true;
    const e = escape();
    keys.forEach((run) => run(e));
    s.draw();
    expect([e.preventDefault.mock.calls.length, s.closed.mock.calls.length]).toEqual([0, 0]);
    menuIsOpen = false;
    const next = escape();
    keys.forEach((run) => run(next));
    expect([next.preventDefault.mock.calls.length, s.closed.mock.calls.length]).toEqual([1, 1]);
  });

  it("its keys are the menu's: React hands them to the volume too, which leaves them alone", async () => {
    const s = await pick(book("complete"));
    const root = s.all("div").find((d) => d.props.role === "dialog")!.props as Record<string, (e: unknown) => void>;
    const from = { target: {}, currentTarget: { contains: () => false, querySelectorAll: () => [] }, preventDefault: vi.fn(), repeat: true };
    root.onKeyDown({ ...from, key: "Tab" });
    root.onKeyDownCapture({ ...from, key: "Enter" });
    expect(from.preventDefault).not.toHaveBeenCalled();
    root.onKeyDown({ ...from, key: "Tab", currentTarget: { contains: () => true, querySelectorAll: () => [] } });
    expect(from.preventDefault).toHaveBeenCalledTimes(1);
  });
});
