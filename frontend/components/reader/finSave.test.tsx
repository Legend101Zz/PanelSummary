import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookDetail, EditionDetail, MeUser } from "@/lib/api";
import { SaveButton } from "@/components/feed/SaveButton";
import { MeContext, type MeState } from "@/lib/me";
import { leaveSave, leftSave } from "@/lib/pendingSave";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { Fin } from "./FinView";
import { Reader } from "./Reader";

// FIN in the reader: when Save is there, that the reader keeps what it says, and that a sign-in that began with it ends on it.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("edition=e1&page=2") }));
vi.mock("@/lib/hooks", async (original) => ({ ...(await original<typeof import("@/lib/hooks")>()), usePoll: () => undefined }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => (server.book instanceof Error ? Promise.reject(server.book) : server.book),
  getEdition: async () => server.edition,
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

beforeEach(() => {
  Object.assign(server, { book: book(), edition: edition() });
  const page = emptyPage();
  const kept: Record<string, string> = {};
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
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
    leaveSave("b1", Date.now());
    const s = await read();
    expect(s.save()).toMatchObject({ bookId: "b1" });
    expect(leftSave(Date.now())).toBe("b1");
  });
  it("not for another book, not without one, and not while the manga has no end", async () => {
    expect((await read()).fin()).toBeUndefined();
    leaveSave("b2", Date.now());
    expect((await read()).fin()).toBeUndefined();
    leaveSave("b1", Date.now());
    server.edition = edition({ status: "drawing" });
    expect((await read()).fin()).toBeUndefined();
  });
});
