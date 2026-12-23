import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type LibraryBook, type MeUser } from "@/lib/api";
import { MeContext, meLoader, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { sendSave } from "@/components/feed/sendSave";
import { Button, Notice } from "@/components/ui";
import { PickedVolume } from "./PickedVolume";
import { SavedRow } from "./SavedRow";
import { ShelfFrame, ShelfScreen } from "./ShelfScreen";
import type { ShelfBook } from "./spine";

// The shelf and a picked-up volume on a stage: what they ask, and what they say after an answer.
type Answer = unknown[] | Error | Promise<unknown[]>;
const server = vi.hoisted(() => ({ books: [] as Answer, saved: [] as Answer, asked: [] as string[], me: (): Promise<unknown> => Promise.reject(new Error("no answer")), resume: async (): Promise<unknown> => ({}), save: async (_: string, saved: boolean): Promise<unknown> => ({ saved }) }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));
// what is drawn into <body> stands in the tree here
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  listBooks: async (scope = "mine") => {
    server.asked.push(scope);
    const answer = await (scope === "saved" ? server.saved : server.books);
    if (answer instanceof Error) throw answer;
    return answer;
  },
  saveBook: (id: string, saved: boolean) => server.save(id, saved),
  getBook: async () => Promise.reject(new Error("no answer")),
  // an edition that does not answer: the shelf has only its own answer about it
  getEdition: async () => Promise.reject(new Error("no answer")),
  getStatus: async () => null,
  getMe: () => server.me(),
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
  Object.assign(server, { books: [], saved: [], asked: [], resume: async () => ({}), save: async (_: string, saved: boolean) => ({ saved }) });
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

const OTHERS = { mine: false, saved: true, can_edit: false, can_make: false, can_see_source: false, owner_handle: "reader_one" };
const saved = (id: string, title: string, over: object = {}) => ({ ...book("complete", { id: `e-${id}`, page_total: 35, pages_accepted: 35, ...over }, OTHERS), id, title });
const JUST = saved("justso", "Three Just So Stories");
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

describe("the two rows of a shelf", () => {
  const open = async (person: MeState) => {
    const s = stage(ShelfScreen, {}, [[MeContext, person]]);
    await s.settle();
    return { s, html: () => renderToStaticMarkup(createElement(MeContext.Provider, { value: person }, s.tree())) };
  };
  const DONE = book("complete", { pages_accepted: 10 });
  const CLOSED = { canMake: false, making: "owner" } as const;

  it("one stand and one lamp hold what was made and what was saved, and the line counts both", async () => {
    Object.assign(server, { books: [DONE], saved: [JUST, saved("jataka", "Thirteen Jataka Tales")] });
    const html = (await open(me())).html();
    expect([count(html, /data-stand=/g), count(html, /data-lamp=""/g)]).toEqual([1, 1]);
    const order = ['id="shelf-made"', 'data-stop="prince"', 'data-stop="add"', 'id="shelf-saved"', 'data-stop="justso"', 'data-stop="jataka"', "data-lamp"].map((x) => html.indexOf(x));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    expect(words(html)).toContain("1 volume made by you. 2 saved from the feed. Pick one up to see what you can do with it.");
    expect(words(html)).toMatch(/01 Made by you .* 02 Saved from the feed/);
    expect(server.asked.sort()).toEqual(["mine", "saved"]);
  });

  it("the second row never holds up the first: its plate is there, and the volumes come onto it", async () => {
    let answer = (_: unknown[]) => {};
    Object.assign(server, { books: [DONE], saved: new Promise<unknown[]>((r) => (answer = r)) });
    const { s, html } = await open(me());
    expect(html()).toContain('data-stop="prince"');
    expect(html()).toContain('Saved from the feed</h2>');
    expect(words(html())).not.toMatch(/Save a manga from the feed|could not be loaded/);
    expect(words(html())).toContain("1 volume made by you. Pick one up");
    answer([JUST]);
    await s.settle();
    expect(html()).toContain('data-stop="justso"');
  });

  it("and the first never holds up its own words: a saved list that fails says so in its own row, and is asked again alone", async () => {
    Object.assign(server, { books: [DONE], saved: new ApiError("no", 500) });
    const { s, html } = await open(me());
    const said = html().indexOf("Your saved manga could not be loaded.");
    expect(said).toBeGreaterThan(html().indexOf('id="shelf-made"'));
    expect(html()).toContain('data-stop="prince"');
    expect(words(html())).not.toContain("The shelf could not be loaded.");
    expect(count(html(), />Try again</g)).toBe(1);
    Object.assign(server, { saved: [JUST], asked: [] });
    // the button in the row itself
    (stage(SavedRow, s.all(SavedRow)[0].props as never).all(Button)[0].props.onClick as () => void)();
    await s.settle();
    expect(server.asked).toEqual(["saved"]);
    expect(html()).toContain('data-stop="justso"');
  });

  it("when neither could be loaded one band says it, with one Try again that asks for both", async () => {
    Object.assign(server, { books: new ApiError("no", 500), saved: new ApiError("no", 500) });
    const { s, html } = await open(me());
    expect(words(html())).toContain("The shelf could not be loaded.");
    expect(words(html())).not.toContain("Your saved manga could not be loaded.");
    expect(count(html(), />Try again</g)).toBe(1);
    Object.assign(server, { books: [DONE], saved: [JUST], asked: [] });
    (s.all(ShelfFrame)[0].props.onRetry as () => void)();
    await s.settle();
    expect(server.asked.sort()).toEqual(["mine", "saved"]);
    expect([html().includes('data-stop="prince"'), html().includes('data-stop="justso"')]).toEqual([true, true]);
  });

  it("a person who cannot make manga and made none has only what they saved: no empty first row, no stand of everybody's manga", async () => {
    server.saved = [JUST];
    const html = (await open(me(CLOSED))).html();
    expect(html).toContain(">My shelf</h1>");
    expect(words(html)).toContain("01 Saved from the feed");
    expect(words(html)).toContain("1 volume saved from the feed. Pick one up to see what you can do with it.");
    expect(words(html)).not.toMatch(/Made by you|Public manga|Add a book|PDF/);
    expect(html).not.toContain('href="/upload"');
    expect(words(html)).toContain("Making new manga is closed right now.");
    expect(server.asked.sort()).toEqual(["mine", "saved"]);
  });
  it("with nothing saved either, the row says what belongs there and leads to the feed", async () => {
    const html = (await open(me(CLOSED))).html();
    expect(words(html)).toContain("Save a manga from the feed and it stands here. Go to the feed");
    expect(html).toMatch(/<a [^>]*href="\/feed"/);
    expect(words(html)).not.toMatch(/\b0 |Pick one up|Tap a volume|Move along the shelf/);
  });
  it("one who made some before making closed has both rows", async () => {
    Object.assign(server, { books: [book("complete", { pages_accepted: 10 }, { can_make: false })], saved: [JUST] });
    const html = (await open(me(CLOSED))).html();
    expect(words(html)).toMatch(/01 Made by you .* 02 Saved from the feed/);
  });

  it("a new maker's empty shelf has the second row too, with what they saved on it, and it can be picked up", async () => {
    server.saved = [JUST];
    const { s, html } = await open(me());
    expect(html()).toContain("Your first volume goes here");
    expect([count(html(), /data-stand=/g), count(html(), /data-lamp=""/g)]).toEqual([1, 1]);
    expect(words(html())).toContain("02 Saved from the feed");
    (s.all(SavedRow)[0].props.onPick as (b: object, el: object) => void)(JUST, { isConnected: true });
    s.draw();
    expect(s.all(PickedVolume)).toHaveLength(1);
  });

  it("Save in the feed, then the shelf before that is answered: the row is asked once more when the save ends", async () => {
    let end = (_: object) => {};
    server.save = () => new Promise((r) => (end = r));
    const pressed = sendSave("justso", true, () => {});
    Object.assign(server, { books: [DONE], saved: [] });
    const { s, html } = await open(me());
    expect(html()).not.toContain('data-stop="justso"');
    server.saved = [JUST];
    end({ saved: true });
    await pressed;
    await s.settle();
    expect(html()).toContain('data-stop="justso"');
    expect(server.asked.filter((x) => x === "saved")).toHaveLength(2);
    expect(server.asked.filter((x) => x === "mine")).toHaveLength(1);
  });

  it("a guest has the stand of public manga, and nothing is asked about saves", async () => {
    server.books = [{ ...DONE, ...OTHERS, saved: false }];
    const html = (await open(me({ user: null, canMake: false }))).html();
    expect(html).toContain(">Public manga</h1>");
    expect(html).not.toContain("Saved from the feed");
    expect(server.asked).toEqual(["public"]);
  });

  it("a later question that fails leaves the saved volumes where they are, and says nothing", async () => {
    Object.assign(server, { books: [DONE], saved: [JUST] });
    const { s, html } = await open(me());
    server.saved = new ApiError("no", 500);
    (s.all(SavedRow)[0].props.onRetry as () => void)();
    await s.settle();
    expect(server.asked.filter((x) => x === "saved")).toHaveLength(2);
    expect(html()).toContain('data-stop="justso"');
    expect(words(html())).not.toContain("could not be loaded");
  });

  it("while nobody knows who this is, because the server does not answer, there is no row that says it is theirs", async () => {
    server.books = new ApiError("no", 0);
    const html = (await open(me({ status: "offline", user: null, canMake: false }))).html();
    expect(html).toContain('data-stand=""');
    expect(html).not.toContain("shelf-saved");
    expect(server.asked).not.toContain("saved");
  });

  it("another person on this browser never sees either row of the one before, also when that answer comes late", async () => {
    Object.assign(server, { books: [DONE], saved: [JUST] });
    const { s, html } = await open(me());
    expect([html().includes('data-stop="prince"'), html().includes('data-stop="justso"')]).toEqual([true, true]);
    let late = (_: unknown[]) => {};
    server.books = new Promise<unknown[]>((r) => (late = r));
    (s.all(ShelfFrame)[0].props.onRetry as () => void)();
    Object.assign(server, { books: new Promise(() => undefined), saved: new Promise(() => undefined) });
    const other = me({ user: { id: "u2", role: "member" } as MeUser });
    s.again({}, [[MeContext, other]]);
    const seen = () => renderToStaticMarkup(createElement(MeContext.Provider, { value: other }, s.tree()));
    expect(seen()).not.toMatch(/data-stop="(prince|justso)"/);
    late([DONE]);
    await s.settle();
    expect(seen()).not.toMatch(/data-stop="(prince|justso)"/);
    expect(seen()).toContain('aria-busy="true"');
  });

  it("nor when their own answers fail, or only one of them is there", async () => {
    const never = new Promise<unknown[]>(() => undefined);
    const no = new ApiError("no", 500);
    for (const [books, saves] of [[no, no], [[], never], [[], no]] as [Answer, Answer][]) {
      Object.assign(server, { books: [DONE], saved: [JUST] });
      const { s } = await open(me());
      Object.assign(server, { books, saved: saves });
      const other = me({ user: { id: "u2", role: "member" } as MeUser });
      s.again({}, [[MeContext, other]]);
      await s.settle();
      const html = renderToStaticMarkup(createElement(MeContext.Provider, { value: other }, s.tree()));
      expect(html).not.toContain('aria-busy="true"');
      expect(html).not.toMatch(/data-stop="(prince|justso)"/);
    }
  });

  it("a saved manga that is still drawn keeps both rows fresh", async () => {
    const ticks: (() => void)[] = [];
    const page = emptyPage({ window: { setTimeout: (run: () => void) => ticks.push(run) } });
    vi.stubGlobal("window", page.window);
    Object.assign(server, { books: [DONE], saved: [saved("justso", "Three Just So Stories", { status: "drawing", pages_accepted: 3 })] });
    const { s } = await open(me());
    server.asked = [];
    ticks.splice(0).forEach((run) => run());
    await s.settle();
    expect(server.asked.sort()).toEqual(["mine", "saved"]);
  });

  describe("signed out in another tab, while this one asks again", () => {
    const THEIRS = { ...book("drawing", {}, { ...OTHERS, saved: false }), id: "theirs" };
    const GUEST = me({ user: null, canMake: false });
    const out = async () => {
      const ticks: (() => void)[] = [];
      vi.stubGlobal("window", emptyPage({ window: { setTimeout: (run: () => void) => ticks.push(run) } }).window);
      Object.assign(server, { books: [book("drawing")], saved: [saved("jataka", "Thirteen Jataka Tales", { status: "drawing" })] });
      let refreshed = () => {};
      const refresh = vi.fn(() => new Promise<void>((r) => (refreshed = r)));
      const { s, html } = await open(me({ refresh }));
      // a guest who asks for their own gets everybody's, and no saves
      Object.assign(server, { books: [THEIRS], saved: new ApiError("Sign in first.", 401), asked: [] });
      ticks.splice(0).forEach((run) => run());
      await s.settle();
      return { s, html, refresh, refreshed: () => refreshed(), ticks };
    };
    it("it asks who this is, and until that is known nobody else's manga is theirs and nothing is said to have failed", async () => {
      const { html, refresh } = await out();
      expect(refresh).toHaveBeenCalled();
      expect(html()).toContain('data-stop="prince"');
      expect(html()).not.toContain('data-stop="theirs"');
      expect(words(html())).toContain("1 volume made by you. 1 saved from the feed.");
      expect(words(html())).not.toContain("could not be loaded");
    });
    it("then it is a guest's shelf, which asks for no saves any more", async () => {
      const { s, refreshed, ticks } = await out();
      server.asked = [];
      s.again({}, [[MeContext, GUEST]]);
      refreshed();
      await s.settle();
      const html = renderToStaticMarkup(createElement(MeContext.Provider, { value: GUEST }, s.tree()));
      expect(html).toContain(">Public manga</h1>");
      expect(html).toContain('data-stop="theirs"');
      expect(words(html)).not.toMatch(/made by you|Saved from the feed|could not be loaded/);
      ticks.splice(0).forEach((run) => run());
      await s.settle();
      expect(new Set(server.asked)).toEqual(new Set(["public"]));
    });
    it("each row finds it out alone: the other has nothing to ask again", async () => {
      for (const answers of [{ books: [THEIRS], saved: [] }, { books: [DONE], saved: new ApiError("Sign in first.", 401) }]) {
        Object.assign(server, answers);
        const refresh = vi.fn(async () => {});
        await open(me({ refresh }));
        expect(refresh).toHaveBeenCalledTimes(1);
      }
    });
    it("both rows find it out at the same moment: one question, and no word of a failure before its answer", async () => {
      const asked: ((answer: object) => void)[] = [];
      server.me = () => new Promise((r) => asked.push(r));
      Object.assign(server, { books: [THEIRS], saved: new ApiError("Sign in first.", 401) });
      // as the provider does it: when two questions overlap, only the answer to the newer one counts
      const loader = meLoader(() => {
        here = GUEST;
        s.again({}, [[MeContext, here]]);
      });
      let here = me({ refresh: loader.refresh });
      const { s } = await open(here);
      const html = () => renderToStaticMarkup(createElement(MeContext.Provider, { value: here }, s.tree()));
      asked[0]({ user: null, signup: "open", google: true, can_make: false });
      await s.settle();
      expect(words(html())).not.toContain("could not be loaded");
      expect(html()).toContain(">Public manga</h1>");
      expect(asked).toHaveLength(1);
    });
    it("only that answer asks: another failure does not, nor the public list of a guest or of somebody nobody knows", async () => {
      const refresh = vi.fn(async () => {});
      Object.assign(server, { books: new ApiError("no", 500), saved: new ApiError("no", 403) });
      await open(me({ refresh }));
      Object.assign(server, { books: [THEIRS] });
      await open(me({ refresh, user: null, canMake: false }));
      const { html } = await open(me({ refresh, status: "offline", user: null, canMake: false }));
      expect(refresh).not.toHaveBeenCalled();
      expect(words(html())).toContain("Can't reach PanelSummary.");
      expect(html()).not.toContain('data-stop="theirs"');
    });
    it("signed in again before the answer: the row says that it failed, and Try again is there", async () => {
      Object.assign(server, { books: [THEIRS], saved: [] });
      const { html } = await open(me());
      expect(html()).not.toContain('data-stop="theirs"');
      expect(words(html())).toContain("The shelf could not be loaded.");
      expect(count(html(), />Try again</g)).toBe(1);
    });
  });

  it("what stands here sizes the next loading view: the first run, only what was saved, or the ordinary shelf again", async () => {
    const kept: Record<string, string> = {};
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v), removeItem: (k: string) => void delete kept[k] });
    const seen = async (person: MeState, books: Answer) => {
      server.books = books;
      await open(person);
      return kept["ps-view-shelf"] ?? null;
    };
    expect(await seen(me(), [])).toBe("first");
    expect(await seen(me(CLOSED), [])).toBe("saved");
    // a question that failed says nothing about the shelf
    expect(await seen(me(), new ApiError("no", 500))).toBe("saved");
    expect(await seen(me(), [DONE])).toBeNull();
    kept["ps-view-shelf"] = "first";
    expect(await seen(me({ user: null, canMake: false }), [])).toBeNull();
  });

  it("a server that does not answer: the first run only on a browser that saw nothing on their shelf, neither made nor saved", async () => {
    const kept: Record<string, string> = {};
    const localStorage = { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v), removeItem: (k: string) => void delete kept[k] };
    vi.stubGlobal("window", emptyPage({ window: { localStorage } }).window);
    const away = async () => {
      Object.assign(server, { books: new ApiError("no", 0), saved: new ApiError("no", 0) });
      return words((await open(me({ status: "offline", user: null, canMake: false }))).html());
    };
    const FIRST = "Your first volume goes here";
    expect(await away()).toContain(FIRST);
    for (const [books, saves] of [[[DONE], []], [[], [JUST]], [new ApiError("no", 500), [JUST]]] as [Answer, Answer][]) {
      Object.assign(server, { books, saved: saves });
      await open(me());
      expect(await away()).not.toContain(FIRST);
      // everything is gone from both: a first run again
      Object.assign(server, { books: [], saved: [] });
      await open(me());
      expect(await away()).toContain(FIRST);
    }
    // one row that is empty says nothing about the other, and a guest's public manga are not on their shelf
    Object.assign(server, { books: [], saved: [JUST] });
    await open(me());
    Object.assign(server, { books: [], saved: new ApiError("no", 500) });
    await open(me());
    expect(await away()).not.toContain(FIRST);
    delete kept["ps.shelf-had-books"];
    server.books = [{ ...DONE, ...OTHERS, saved: false }];
    await open(me({ user: null, canMake: false }));
    expect(await away()).toContain(FIRST);
  });

  describe("off the shelf again", () => {
    const picked = async () => {
      Object.assign(server, { books: [DONE], saved: [JUST, saved("jataka", "Thirteen Jataka Tales")] });
      const { s, html } = await open(me());
      (s.all(SavedRow)[0].props.onPick as (b: object, el: object) => void)(JUST, { isConnected: true });
      s.draw();
      return { s, html, gone: s.props(PickedVolume)!.onUnsaved! };
    };
    it("the volume leaves the row at once, the dialog goes with it, and a screen reader hears it", async () => {
      const { s, html, gone } = await picked();
      server.saved = [saved("jataka", "Thirteen Jataka Tales")];
      gone("justso");
      s.draw();
      expect(s.all(PickedVolume)).toHaveLength(0);
      expect(html()).not.toContain('data-stop="justso"');
      expect(html()).toContain('data-stop="jataka"');
      expect(html()).toMatch(/<p role="status"[^>]*>Removed from your shelf\.<\/p>/);
      expect(words(html())).toContain("1 volume made by you. 1 saved from the feed.");
      await s.settle();
      expect(html()).not.toContain('data-stop="justso"');
    });
    it("an answer that was on its way from before does not bring it back", async () => {
      const { s, html, gone } = await picked();
      let late = (_: unknown[]) => {};
      server.saved = new Promise<unknown[]>((r) => (late = r));
      (s.all(SavedRow)[0].props.onRetry as () => void)();
      server.saved = [saved("jataka", "Thirteen Jataka Tales")];
      gone("justso");
      late([JUST, saved("jataka", "Thirteen Jataka Tales")]);
      await s.settle();
      expect(html()).not.toContain('data-stop="justso"');
      expect(html()).toContain('data-stop="jataka"');
    });
  });
});

describe("Remove from my shelf on a picked-up volume", () => {
  const spineEl = { isConnected: true, closest: () => null, querySelector: () => null } as unknown as HTMLElement;
  const pickedUp = (who: Partial<MeState> = {}) => {
    const onUnsaved = vi.fn();
    const s = stage(PickedVolume, { book: JUST as unknown as ShelfBook, spineEl, onClose: () => undefined, onUnsaved }, [[MeContext, me(who)]]);
    const key = () => s.all(Button).find((b) => /shelf|Removing/.test(String(b.props.children)))!;
    const press = async () => {
      (key().props.onClick as () => void)();
      await s.settle();
    };
    return { s, key, press, onUnsaved, said: () => s.all(Notice).map((n) => n.props.title) };
  };

  it("asks the server once, and says so to the shelf", async () => {
    const asked: unknown[] = [];
    server.save = async (id, to) => (asked.push([id, to]), { saved: to });
    const { press, onUnsaved, said } = pickedUp();
    await press();
    expect(asked).toEqual([["justso", false]]);
    expect(onUnsaved.mock.calls).toEqual([["justso"]]);
    expect(said()).toEqual([]);
  });
  it("while it is out the button works, and a second press asks nothing", async () => {
    let done = () => {};
    let asked = 0;
    server.save = () => new Promise((r) => (asked++, (done = () => r({ saved: false }))));
    const { key, press, onUnsaved } = pickedUp();
    const first = key();
    await press();
    expect(key().props.loading).toBe(true);
    (first.props.onClick as () => void)();
    expect(asked).toBe(1);
    expect(onUnsaved).not.toHaveBeenCalled();
    done();
    await new Promise((r) => setTimeout(r, 0));
    expect(onUnsaved).toHaveBeenCalledTimes(1);
  });
  it("refused, or no clear answer: it stays on the shelf, says why, and can be pressed again", async () => {
    const { key, press, onUnsaved, said } = pickedUp();
    server.save = async () => Promise.reject(new ApiError("No.", 403));
    await press();
    expect(said()).toEqual(["Saving did not work. Try again."]);
    expect(key().props.loading).toBeFalsy();
    server.save = async () => Promise.reject(new ApiError("gone", 0));
    await press();
    expect(said()).toEqual(["We could not tell if this worked. Try again."]);
    expect(onUnsaved).not.toHaveBeenCalled();
  });
  it("signed out in the meantime: the app asks who is here, and no words are said", async () => {
    let asked = 0;
    const { key, press, onUnsaved, said } = pickedUp({ refresh: async () => void asked++ });
    server.save = async () => Promise.reject(new ApiError("Sign in first.", 401));
    await press();
    expect(asked).toBe(1);
    expect(said()).toEqual([]);
    expect(key().props.loading).toBeFalsy();
    expect(onUnsaved).not.toHaveBeenCalled();
  });
  it("its line sets the maker's name in bold, its badge says where it is from, and Resume's room is not kept", () => {
    const { s } = pickedUp();
    const html = renderToStaticMarkup(createElement(MeContext.Provider, { value: me() }, s.tree()));
    expect(html).toContain("Made by <b>@reader_one</b> · 35 pages. Saved from the feed.");
    expect(count(html, />Saved from the feed</g)).toBe(2);
    expect(html).not.toContain("data-room");
    expect(html).not.toContain("Keep private");
  });
});

describe("the room of the line under Resume drawing", () => {
  const spineEl = { isConnected: true, closest: () => null, querySelector: () => null } as unknown as HTMLElement;
  const GO = { can_start: true, code: null, message: null, resets_at: null };
  const STATES = { drawing: book("drawing"), stopped: book("failed", { provider_stop: { code: "FREE_NOT_WORKING" }, go_on: GO }), finished: book("complete") };
  const THEIRS = { mine: false, can_edit: false, can_make: false };
  const rooms = (first: LibraryBook, ...then: LibraryBook[]) => {
    const props = { spineEl, onClose: () => undefined };
    const s = stage(PickedVolume, { ...props, book: first as ShelfBook }, [[MeContext, me()]]);
    const room = () => renderToStaticMarkup(createElement(MeContext.Provider, { value: me() }, s.tree())).includes('data-room="Press again to resume drawing."');
    return [room(), ...then.map((b) => (s.again({ ...props, book: b as ShelfBook }), room()))];
  };

  // on a phone the sheet stands on its lower edge: room that comes or goes under the buttons moves them away from the finger
  it.each([
    ["it stops", STATES.stopped],
    ["it is finished", STATES.finished],
  ])("is there from the start on a volume that is being drawn, and stays when %s", (_, then) => {
    expect(rooms(STATES.drawing, then)).toEqual([true, true]);
  });
  it("stays when the drawing goes on", () => {
    expect(rooms(STATES.stopped, STATES.drawing)).toEqual([true, true]);
  });
  it("is not there on a finished volume, nor for a reader, who never has Resume drawing", () => {
    expect(rooms(STATES.finished)).toEqual([false]);
    expect(rooms({ ...STATES.drawing, ...THEIRS }, { ...STATES.stopped, ...THEIRS })).toEqual([false, false]);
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
