import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type LibraryBook, type MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { Button, Notice } from "@/components/ui";
import { PickedVolume } from "./PickedVolume";
import { ShelfScreen } from "./ShelfScreen";
import type { ShelfBook } from "./spine";

// The shelf and a picked-up volume on a stage: what they ask, and what they say after an answer.
const server = vi.hoisted(() => ({ books: [] as unknown[], resume: async (): Promise<unknown> => ({}) }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  listBooks: async () => server.books,
  // an edition that does not answer: the shelf has only its own answer about it
  getEdition: async () => Promise.reject(new Error("no answer")),
  getStatus: async () => null,
  resumeEdition: () => server.resume(),
}));

const FREE = { limit: 10, used: 10, left: 0, goes_on_left: 5, resets_at: "2099-01-01T00:00:00Z" };
const me = (over: Partial<MeState> = {}): MeState => ({ status: "ready", user: { id: "u1", role: "member" } as MeUser, signup: "open", google: true, canMake: true, making: "open", canDelete: false, free: FREE, refresh: async () => {}, ...over });
const book = (status: string, over: object = {}, flags: object = {}) =>
  ({
    id: "prince", title: "Two Tales", author: "Oscar Wilde", status: "parsed", error: null, page_count: 40, word_count: 9000, section_count: 2, created_at: "2026-12-18T00:00:00Z",
    owner_handle: "sample", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true, ...flags,
    latest_edition: { id: "e1", status, page_total: 10, pages_accepted: 4, ...over },
  }) as unknown as LibraryBook & ShelfBook;

beforeEach(() => {
  Object.assign(server, { books: [], resume: async () => ({}) });
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  return () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

describe("the shelf of a member", () => {
  const shelf = async (person: MeState, books: LibraryBook[]) => {
    server.books = books;
    const s = stage(ShelfScreen, {}, [[MeContext, person]]);
    await s.settle();
    return renderToStaticMarkup(createElement(MeContext.Provider, { value: person }, s.tree()));
  };
  const waiting = book("queued", { page_total: 0, pages_accepted: 0 });

  it("their own manga that waits is in line, also when only the shelf's answer is there", async () => {
    expect(await shelf(me(), [waiting])).toMatch(/aria-label="[^"]*In line\./);
  });
  it("the site owner's own is not: it is not in that line", async () => {
    expect(await shelf(me({ user: { id: "u1", role: "owner" } as MeUser, free: undefined }), [waiting])).not.toContain("In line");
  });
  it("is My shelf also while making is closed, without Add a book", async () => {
    const html = await shelf(me({ canMake: false, making: "owner" }), [book("complete", { pages_accepted: 10 }, { can_make: false })]);
    expect(html).toContain(">My shelf</h1>");
    expect(html).not.toContain('href="/upload"');
  });
});

describe("Resume drawing on a picked-up volume", () => {
  const stopped = book("failed", { provider_stop: { code: "FREE_NOT_WORKING" }, go_on: { can_start: true, code: null, message: null, resets_at: null } });
  const spineEl = { isConnected: true, closest: () => null, querySelector: () => null } as unknown as HTMLElement;
  const pickedUp = (person: MeState = me()) => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    const onResumed = vi.fn();
    const props = { book: stopped as ShelfBook, spineEl, onClose: () => undefined, onResumed };
    const s = stage(PickedVolume, props, [[MeContext, person]]);
    const press = async () => {
      const key = s.all(Button).find((b) => b.props.children === "Resume drawing")!;
      const el = {};
      clock.mockReturnValue(5000);
      (key.props.onPointerDown as (e: object) => void)({ isPrimary: true, button: 0, currentTarget: el });
      (key.props.onClick as (e: object) => void)({ currentTarget: el });
      await s.settle();
    };
    const said = () => s.all(Notice).map((n) => n.props.title);
    return { s, press, said, onResumed, show: (b: LibraryBook) => s.again({ ...props, book: b as ShelfBook }) };
  };

  it("refused: it says why, with the number of the account's free pages, and the shelf is asked again", async () => {
    server.resume = async () => Promise.reject(new ApiError("No.", 409, { code: "FREE_PAGES_OUT" }));
    const { press, said, onResumed } = pickedUp();
    await press();
    expect(said()).toEqual(["You used your 10 free pages."]);
    expect(onResumed).toHaveBeenCalledTimes(1);
  });
  it("a second press while the first is out sends nothing", async () => {
    const answers: (() => void)[] = [];
    server.resume = () => new Promise((_, reject) => answers.push(() => reject(new ApiError("No.", 409, { code: "ONE_RUN" }))));
    const { s, press } = pickedUp();
    // both presses find the button as it was drawn before the first: two clicks in one tick
    const key = s.all(Button).find((b) => b.props.children === "Resume drawing")!;
    await press();
    const el = {};
    (key.props.onPointerDown as (e: object) => void)({ isPrimary: true, button: 0, currentTarget: el });
    (key.props.onClick as (e: object) => void)({ currentTarget: el });
    await s.settle();
    expect(answers).toHaveLength(1);
    // the first was refused: the next press is a new one
    answers[0]();
    await s.settle();
    await press();
    expect(answers).toHaveLength(2);
  });
  it("its line follows the clock: when the day has ended it no longer says that the pages come back", async () => {
    const ticks: (() => void)[] = [];
    vi.stubGlobal("setInterval", (run: () => void) => ticks.push(run));
    vi.stubGlobal("clearInterval", () => undefined);
    const began = Date.parse("2026-12-22T18:00:00Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(began);
    const day = book("failed", { provider_stop: { code: "FREE_DAY_CAP" }, go_on: { can_start: false, code: "FREE_DAY_BUDGET", message: "Free pages are used up for today.", resets_at: "2026-12-23T00:00:00Z" } });
    const { s, show } = pickedUp();
    show(day);
    await s.settle();
    const line = () => s.all("p").map((p) => p.props.children).find((c) => typeof c === "string" && /4 of 10 pages/.test(c));
    expect(line()).toMatch(/come back/);
    now.mockReturnValue(Date.parse("2026-12-23T00:00:30Z"));
    ticks.forEach((run) => run());
    await s.settle();
    expect(line()).not.toMatch(/come back/);
  });
  it("no clear answer, and then the shelf shows the run: it no longer says that it could not confirm it", async () => {
    server.resume = async () => Promise.reject(new ApiError("Bad gateway", 502));
    const { s, press, said, show } = pickedUp();
    await press();
    expect(said()).toEqual(["We could not confirm that the drawing resumed. Open the book to see."]);
    // still stopped, only read again: nothing is known yet
    show({ ...stopped });
    expect(said()).toHaveLength(1);
    show(book("drawing", { page_one_ready: true }));
    expect(said()).toEqual([]);
    // and it does not come back with a later stop
    show(stopped);
    await s.settle();
    expect(said()).toEqual([]);
  });
  it("the run was on the shelf before the lost answer was: nothing is said about it", async () => {
    let lose = () => {};
    server.resume = () => new Promise((_, reject) => (lose = () => reject(new ApiError("Bad gateway", 502))));
    const { s, press, said, show } = pickedUp();
    await press();
    show(book("drawing", { page_one_ready: true }));
    lose();
    await s.settle();
    expect(said()).toEqual([]);
  });
});
