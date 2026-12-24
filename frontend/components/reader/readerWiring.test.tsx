import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type BookDetail, type EditionDetail, type GoOn, type MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { FREE_ASK_MS, REFUSAL_STANDS_MS } from "@/components/book/freeLogic";
import { RelayContext, type Relay } from "@/components/relay/RelayProvider";
import { Answer, PageState, Reader } from "./Reader";
import { ReaderPaidButton } from "./ReaderPaidButton";

// The reader on a stage: what it gives to the sheet of a page that is not drawn (PageState), and what it asks. The sheet has tests of its own.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown, free: {} as unknown, resume: async (..._: unknown[]): Promise<unknown> => ({}), page: "pending", asked: [] as string[] }));
const polls = vi.hoisted(() => ({ list: [] as { task: () => unknown; ms: number; active: boolean }[] }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("edition=e1&page=2") }));
vi.mock("@/lib/hooks", async (original) => ({
  ...(await original<typeof import("@/lib/hooks")>()),
  usePoll: (task: () => unknown, ms: number, active: boolean) => void polls.list.push({ task, ms, active }),
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => server.book,
  getEdition: async () => (server.asked.push("edition"), server.edition),
  loadPage: async (_: string, n: number) => ({ page_number: n, status: server.page, error: null }),
  getMe: async () => (server.asked.push("me"), { free: server.free }),
  resumeEdition: (...args: unknown[]) => server.resume(...args),
}));

const FREE = { limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: "2099-01-01T00:00:00Z" };
const yes: GoOn = { can_start: true, code: null, message: null, resets_at: null };
const no = (code: string, resets_at: string | null = null): GoOn => ({ can_start: false, code, message: `The server's sentence about ${code}.`, resets_at }) as GoOn;
const book = (over: Partial<BookDetail> = {}) => ({ id: "b1", title: "Two Tales", can_make: true, mine: true, sections: [], ...over }) as unknown as BookDetail;
const edition = (over: object = {}) =>
  ({ id: "e1", book_id: "b1", status: "cancelled", lane: "free", page_total: 4, provider_stop: null, go_on: yes, pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "pending" }], ...over }) as unknown as EditionDetail;
const who = (role: "owner" | "member" | null, status: MeState["status"] = "ready"): [object, unknown][] => [
  [MeContext, { status, user: role ? ({ id: "u1", role } as MeUser) : null, signup: "open", google: true, canMake: true, making: "open", canDelete: false, refresh: async () => {} } satisfies MeState],
];
const open = async (person = who("member"), bookId = "b1") => {
  const s = stage(Reader, { bookId }, person as never);
  await s.settle();
  return { ...s, sheet: () => s.props(PageState)! };
};
/** The polls of the last run of the reader: the ones that ask again because a reason may have ended. */
const asksAgain = (s: { draw: () => void }) => {
  polls.list = [];
  s.draw();
  return polls.list.filter((p) => p.ms === FREE_ASK_MS && p.active);
};
const refuse = (code: string, message = `The server's sentence about ${code}.`, resetsAt?: string) => {
  server.resume = async () => Promise.reject(new ApiError(message, 409, { code, resetsAt }));
};

beforeEach(() => {
  Object.assign(server, { book: book(), edition: edition(), free: FREE, resume: async () => ({}), page: "pending", asked: [] });
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  return () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  };
});

describe("who reads: only a member who may make this manga has free pages", () => {
  it("a member gets their free pages and what the server says about going on", async () => {
    server.edition = edition({ go_on: no("FREE_PAGES_OUT") });
    const { sheet } = await open();
    expect(sheet().free).toMatchObject({ state: FREE, block: { code: "FREE_PAGES_OUT" }, said: false });
  });
  it("the site owner does not, also on a member's manga, and is not asked about", async () => {
    server.edition = edition({ go_on: no("FREE_PAGES_OUT") });
    const { sheet } = await open(who("owner"));
    expect(sheet().free).toBeNull();
    expect(server.asked).not.toContain("me");
  });
  it("a reader of somebody else's manga does not", async () => {
    server.book = book({ can_make: false, mine: false });
    expect((await open()).sheet().free).toBeNull();
  });
  it("while nobody says who this is, the lane of the manga does", async () => {
    expect((await open(who(null, "loading"))).sheet().free).not.toBeNull();
    server.edition = edition({ lane: "owner" });
    expect((await open(who(null, "loading"))).sheet().free).toBeNull();
  });
  it("the sheet knows whose manga it is", async () => {
    expect((await open()).sheet().mine).toBe(true);
    server.book = book({ mine: false });
    expect((await open()).sheet().mine).toBe(false);
  });
});

describe("one press at a time", () => {
  it("a second press while the first is out sends nothing; after its answer the next one does", async () => {
    for (const person of [who("member"), who("owner")]) {
      const answers: (() => void)[] = [];
      server.resume = () => new Promise((_, reject) => answers.push(() => reject(new ApiError("No.", 422))));
      const s = await open(person);
      const { onRetry } = s.sheet();
      onRetry("resume");
      onRetry("resume"); // in the same tick: nothing was drawn between the two
      await s.settle();
      s.sheet().onRetry("retry");
      await s.settle();
      expect(answers).toHaveLength(1);
      answers[0]();
      await s.settle();
      s.sheet().onRetry("resume");
      await s.settle();
      expect(answers).toHaveLength(2);
    }
  });
});

describe("a refused press", () => {
  it("of a member with a code of the free pages: the reason takes the place of the button, and the numbers are asked again", async () => {
    const s = await open();
    refuse("FREE_AGAIN_TODAY", "You continued a free manga 5 times today.", "2099-01-01T00:00:00Z");
    server.asked = [];
    s.sheet().onRetry("resume");
    await s.settle();
    expect(s.sheet().free).toMatchObject({ block: { code: "FREE_AGAIN_TODAY", times: 5 }, said: true });
    expect(s.sheet().retryError).toBeNull();
    expect(server.asked).toContain("me");
  });
  it("of the site owner keeps the server's words beside the button", async () => {
    const s = await open(who("owner"));
    refuse("ONE_RUN", "A manga is being drawn.");
    s.sheet().onRetry("resume");
    await s.settle();
    expect(s.sheet().free).toBeNull();
    expect(s.sheet().retryError).toContain("A manga is being drawn.");
  });
  it("ends when an edition comes that no longer gives the reason, and not at once", async () => {
    const s = await open();
    refuse("ONE_RUN");
    s.sheet().onRetry("resume");
    await s.settle();
    const [again] = asksAgain(s);
    await again.task();
    await s.settle();
    expect(s.sheet().free?.block?.code).toBe("ONE_RUN");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + REFUSAL_STANDS_MS + 1);
    await again.task();
    await s.settle();
    vi.mocked(Date.now).mockRestore();
    expect(s.sheet().free?.block).toBeNull();
  });
  it("is the answer to the press just now only on the page where it was pressed: a page turn does not read it out again", async () => {
    let turn = () => {};
    window.addEventListener = ((type: string, run: () => void) => void (type === "popstate" && (turn = run))) as typeof window.addEventListener;
    for (const [person, code] of [[who("member"), "FREE_PAGES_OUT"], [who("owner"), undefined]] as const) {
      const s = await open(person);
      const to = async (page: number) => {
        window.location.href = `http://site.test/books/b1/read?edition=e1&page=${page}`;
        turn();
        await s.settle();
        expect(s.sheet().pageNumber).toBe(page);
      };
      // page 3 is loaded already, so its sheet is there in the first draw after the turn
      await to(3);
      await to(2);
      server.resume = async () => Promise.reject(new ApiError("No.", 409, { code }));
      s.sheet().onRetry("resume");
      await s.settle();
      expect(s.sheet().answered).toBe(true);
      await to(3);
      // not even in the first draw of the new page: that is when a new sheet would take the focus and be read out
      expect(s.history(PageState).filter((p) => p.pageNumber === 3 && (p.answered || p.free?.said))).toEqual([]);
      expect(s.sheet().answered).toBe(false);
      expect(s.sheet().free?.said ?? false).toBe(false);
      window.location.href = "http://site.test/";
    }
  });
  it("takes the focus that the pressed button lost, and leaves a focus that is somewhere else", () => {
    const focused = (active: unknown, now = true) => {
      const focus = vi.fn();
      (document as { activeElement: unknown }).activeElement = active;
      stage(Answer, { now, children: "No." }, [], () => ({ focus, matches: () => false }));
      return focus.mock.calls.length;
    };
    expect(focused(document.body)).toBe(1);
    expect(focused({})).toBe(0);
    expect(focused(document.body, false)).toBe(0);
  });
  it("says nothing about another book", async () => {
    const s = await open();
    refuse("FREE_PAGES_OUT");
    s.sheet().onRetry("resume");
    await s.settle();
    expect(s.sheet().free?.block?.code).toBe("FREE_PAGES_OUT");
    server.edition = edition({ book_id: "b2" });
    server.book = book({ id: "b2" });
    s.again({ bookId: "b2" });
    await s.settle();
    expect(s.sheet().free?.block).toBeNull();
  });
});

describe("a reason that may have ended is asked again", () => {
  const with_ = async (goOn: GoOn) => {
    server.edition = edition({ go_on: goOn });
    return open();
  };
  it("another manga of theirs may be done; the day may be over", async () => {
    for (const goOn of [no("ONE_RUN"), no("FREE_DAY_BUDGET", "2020-01-01T00:00:00Z")]) {
      const s = await with_(goOn);
      const [again] = asksAgain(s);
      expect(again, goOn.code!).toBeDefined();
      server.asked = [];
      server.edition = edition();
      await again.task();
      await s.settle();
      expect(server.asked).toContain("edition");
      expect(s.sheet().free?.block).toBeNull();
    }
  });
  it("not while the day goes on, not for pages that are used up, and not with nothing in the way", async () => {
    for (const goOn of [no("FREE_DAY_BUDGET", "2099-01-01T00:00:00Z"), no("FREE_PAGES_OUT"), yes]) expect(asksAgain(await with_(goOn)), String(goOn.code)).toEqual([]);
  });
});

describe("a manga that may go on with the person's own key", () => {
  const OWN = { lane: "own_key", pair: "minimax-flash" };
  const press = async (over: object, key: Relay["key"] = { saved: true, tested_at: "2026-12-20T10:00:00Z" }) => {
    const sent: unknown[][] = [];
    const began: unknown[] = [];
    server.edition = edition(over);
    server.resume = async (...args) => (sent.push(args), { edition: { id: "e1", book_id: "b1" } });
    const relay = { state: "off", calls: 0, run: null, key, ready: async () => (key.saved ? "open" : "no-key"), start: (run) => void began.push(run) } as Relay;
    const s = await open([...who("member"), [RelayContext, relay]]);
    s.sheet().onRetry("resume");
    await s.settle();
    return { sent, began, sheet: s.sheet() };
  };
  it("the press names lane and model, and this tab draws it", async () => {
    const { sent, began } = await press({ lane: "own_key", pair: "minimax-flash", go_on_lanes: ["own_key"] });
    expect(sent).toEqual([["e1", OWN]]);
    expect(began).toEqual([{ edition_id: "e1", book_id: "b1" }]);
  });
  it("the free pages first, and the key when they are used up", async () => {
    expect((await press({ go_on_lanes: ["free", "own_key"] })).sent).toEqual([["e1", { lane: "free" }]]);
    server.free = { ...FREE, used: 10, left: 0 };
    expect((await press({ go_on_lanes: ["free", "own_key"], go_on: no("FREE_PAGES_OUT") })).sent).toEqual([["e1", OWN]]);
  });
  it.each([
    ["retry", "failed", "Retry failed pages", "Retry with my key"],
    ["resume", "pending", "Resume drawing", "Keep drawing with my key"],
  ] as const)("%s, refused on the free pages: the key pays for the next press, and that is another button with other words", async (kind, status, before, after) => {
    server.edition = edition({ status: "completed_with_failures", go_on_lanes: ["free", "own_key"], pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status }] });
    server.page = status;
    const sent: unknown[] = [];
    server.resume = async (_, who) => {
      sent.push(who);
      throw new ApiError("No free page is left.", 409, { code: "FREE_PAGES_OUT" });
    };
    const relay = { state: "off", calls: 0, run: null, key: { saved: true, tested_at: "2026-12-20T10:00:00Z" }, stoppedHere: null, someoneElse: false, ready: async () => "open", start: () => undefined } as Relay;
    const s = await open([...who("member"), [RelayContext, relay]]);
    const button = () => {
      const found = stage(PageState, s.sheet()).all(ReaderPaidButton)[0];
      return { key: found.key, words: found.props.children, press: found.props.onPress as () => void };
    };
    const first = button();
    first.press();
    await s.settle();
    const second = button();
    second.press();
    await s.settle();
    expect(sent).toEqual([{ lane: "free" }, OWN]);
    expect([first.words, second.words]).toEqual([before, after]);
    expect(second.key).not.toBe(first.key);
    expect(kind).toBe(first.key!.split(":")[0]);
  });
  it("what the server says about the own key is not said about the free pages", async () => {
    const { sheet } = await press({ lane: "own_key", go_on_lanes: ["own_key", "free"], go_on: no("OWN_KEY_TODAY", "2099-01-01T00:00:00Z") });
    expect(sheet.free!.block).toBeNull();
    expect(sheet.ways).toMatchObject({ own: { does: "wait", why: { code: "OWN_KEY_TODAY" } }, first: "own" });
  });
  it("no key in this browser: nothing goes out", async () => {
    const { sent, sheet } = await press({ lane: "own_key", go_on_lanes: ["own_key"] }, { saved: false, tested_at: null });
    expect(sent).toEqual([]);
    expect(sheet.ways).toMatchObject({ own: { does: "add" } });
  });
});
