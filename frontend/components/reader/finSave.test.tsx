import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type BookDetail, type EditionDetail, type MeUser } from "@/lib/api";
import { SaveButton } from "@/components/feed/SaveButton";
import { sendSave } from "@/components/feed/sendSave";
import { MeContext, type MeState } from "@/lib/me";
import { PENDING_SAVE_KEY, leaveSave, leftSave } from "@/lib/pendingSave";
import { Button } from "@/components/ui";
import { addressed, elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { Fin } from "./FinView";
import { Reader } from "./Reader";

// FIN in the reader: when Save is there, that the reader keeps what it says, and that a sign-in that began with it ends on it.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown, saving: null as Promise<unknown> | null }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("edition=e1&page=2") }));
vi.mock("@/lib/hooks", async (original) => ({ ...(await original<typeof import("@/lib/hooks")>()), usePoll: () => undefined }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => (server.book instanceof Error ? Promise.reject(server.book) : server.book),
  getEdition: async () => (server.edition instanceof Error ? Promise.reject(server.edition) : server.edition),
  saveBook: () => server.saving,
  loadPage: async (_: string, n: number) => ({ page_number: n, status: "accepted", svg: "<svg/>", panels: [], error: null }),
}));

const book = (over: Partial<BookDetail> = {}) => ({ id: "b1", title: "Two Tales", mine: false, visibility: "public", owner_handle: "writer", saved: false, can_make: false, sections: [], ...over }) as unknown as BookDetail;
const edition = (over: object = {}) =>
  ({ id: "e1", book_id: "b1", status: "complete", page_total: 2, pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "accepted" }], ...over }) as unknown as EditionDetail;
const ME: MeState = { status: "ready", user: { id: "u1", role: "member" } as MeUser, signup: "open", google: true, canMake: false, making: "owner", canDelete: true, refresh: async () => {} };

const read = async (bookId = "b1") => {
  const s = stage(Reader, { bookId }, [[MeContext, ME]]);
  await s.settle();
  return {
    ...s,
    fin: () => s.props(Fin),
    save: () => (s.props(Fin)?.save ? elementsWith(s.props(Fin)!.save, "bookId")[0].props : null) as Parameters<typeof SaveButton>[0] | null,
    async next() {
      const next = s.all("button").find((b) => b.props["aria-label"] === "Next page")!;
      (next.props.onClick as () => void)();
      await s.settle();
    },
  };
};

let site: ReturnType<typeof addressed>;
beforeEach(() => {
  Object.assign(server, { book: book(), edition: edition() });
  const page = emptyPage({ window: (site = addressed("/books/b1/read?edition=e1&page=2&back=save0a1b2c3d")) });
  const kept: Record<string, string> = {};
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v), removeItem: (k: string) => void delete kept[k] });
  return () => vi.unstubAllGlobals();
});

describe("FIN of somebody else's manga", () => {
  it("has the way to the next manga, and Save as the server says it", async () => {
    for (const saved of [false, true]) {
      server.book = book({ saved });
      const s = await read();
      await s.next();
      expect(s.fin()).toMatchObject({ nextHref: "/feed?book=b1&after=1", madeBy: { mine: false, owner_handle: "writer" } });
      expect(s.save()).toMatchObject({ bookId: "b1", saved, mine: false });
    }
  });
  it("keeps what Save says, also when FIN is closed and opened again", async () => {
    const s = await read();
    await s.next();
    s.save()!.onChange(true);
    await s.settle();
    expect(s.save()!.saved).toBe(true);
    (s.all("button").find((b) => b.props["aria-label"] === "Previous page")!.props.onClick as () => void)();
    await s.settle();
    expect(s.fin()).toBeUndefined();
    await s.next();
    expect(s.save()!.saved).toBe(true);
  });
  it("a save that is under way when the reader opens is newer than what the book says, also when it ends before FIN", async () => {
    for (const ends of ["before", "after"]) {
      let done = (_: unknown) => {};
      server.saving = new Promise((r) => (done = r));
      void sendSave("b1", true, () => {});
      const s = await read();
      if (ends === "before") {
        done({ saved: true });
        await s.settle();
      }
      await s.next();
      expect(s.save()!.saved, ends).toBe(true);
      done({ saved: true });
      await s.settle();
    }
  });
  it("tells the server nothing by being there: no way on is fetched before it is pressed", async () => {
    for (const mine of [false, true]) {
      server.book = book({ mine });
      const s = await read();
      await s.next();
      const fin = stage(Fin, s.fin()!, [[MeContext, ME]]);
      const ways = fin.all(Button).map((b) => b.props as { href?: string; prefetch?: false });
      expect(ways.map((w) => w.href)).toEqual(mine ? ["/books/b1", "/shelf"] : ["/feed?book=b1&after=1", "/feed?book=b1"]);
      // the way back too: nothing else in the reader leads there, so its request would say that somebody is at the end
      expect(ways.map((w) => w.prefetch)).toEqual([false, false]);
    }
  });
  it("a late answer about another book changes nothing here", async () => {
    const s = await read();
    await s.next();
    const late = s.save()!.onChange;
    server.book = book({ id: "b2" });
    server.edition = edition({ book_id: "b2" });
    s.again({ bookId: "b2" });
    await s.settle();
    late(true);
    await s.settle();
    await s.next();
    expect(s.save()).toMatchObject({ bookId: "b2", saved: false });
  });
  it("has no Save where the server would refuse it: a private or a hidden manga that the site owner reads, one without its first page, their own, and a book nobody told about", async () => {
    for (const b of [book({ visibility: "private" }), book({ undrawn: true }), book({ mine: true }), new Error("no answer")]) {
      server.book = b;
      const s = await read();
      await s.next();
      expect(s.fin()).toBeDefined();
      expect(s.save()).toBeNull();
    }
  });
});

describe("back from a sign-in that began with Save on FIN", () => {
  it("FIN is there again, for this book, and the save is left to its button", async () => {
    leaveSave("b1", "back=save0a1b2c3d", Date.now());
    const s = await read();
    expect(s.save()).toMatchObject({ bookId: "b1" });
    expect(leftSave(Date.now())).toBe("b1");
  });
  it("not for another book, not without one, and not while the manga has no end", async () => {
    expect((await read()).fin()).toBeUndefined();
    leaveSave("b2", "back=save0a1b2c3d", Date.now());
    expect((await read()).fin()).toBeUndefined();
    leaveSave("b1", "back=save0a1b2c3d", Date.now());
    server.edition = edition({ status: "drawing" });
    expect((await read()).fin()).toBeUndefined();
  });
  it.each([
    ["it is their own", { book: book({ mine: true }) }],
    ["it went private, and they may read it", { book: book({ visibility: "private" }) }],
    ["it is not there for them any more", { book: new ApiError("gone", 404), edition: new ApiError("gone", 404) }],
    ["it is being drawn again, and has no end now", { edition: edition({ status: "drawing" }) }],
  ])("ends where there is no Save for them: %s. Nothing waits for whoever signs in next, and the address is clean", async (_, over) => {
    Object.assign(server, over);
    leaveSave("b1", "back=save0a1b2c3d", Date.now());
    await read();
    expect(sessionStorage.getItem(PENDING_SAVE_KEY)).toBeNull();
    site.later(0);
    expect(site.location.search).toBe("?edition=e1&page=2");
  });
  it("stays while the book or the manga is not known: no answer, or a lost one", async () => {
    for (const over of [{ book: new ApiError("lost", 0) }, { edition: new ApiError("lost", 0) }]) {
      Object.assign(server, { book: book(), edition: edition() }, over);
      leaveSave("b1", "back=save0a1b2c3d", Date.now());
      await read();
      site.later(0);
      expect(leftSave(Date.now())).toBe("b1");
    }
  });
});
