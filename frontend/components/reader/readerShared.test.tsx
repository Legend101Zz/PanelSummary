import Link from "next/link";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type BookDetail, type EditionDetail, type MeUser } from "@/lib/api";
import { CardMenu } from "@/components/feed/CardMenu";
import { SaveButton } from "@/components/feed/SaveButton";
import { MeContext, type MeState } from "@/lib/me";
import { addressed, elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { Fin } from "./FinView";
import { PageState, Reader, type SharedView } from "./Reader";
import { SharedReader } from "./SharedReader";
import { SharedStrip } from "./SharedStrip";

// The reader on a shared page: who shared it, the address, the ways out, and a secret link that goes with every question and can be turned off at any time.
const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
const B = "0123456789abcdef01234567";
const server = vi.hoisted(() => ({ book: {} as unknown, editions: [] as unknown, edition: {} as unknown, parts: {} as Record<string, unknown>, whose: {} as unknown, asked: [] as string[], failed: [] as number[], wrongPages: null as unknown, query: "", held: null as Promise<void> | null, heldList: null as Promise<void> | null }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(server.query), usePathname: () => window.location.pathname }));
vi.mock("@/lib/hooks", async (original) => ({ ...(await original<typeof import("@/lib/hooks")>()), usePoll: () => undefined }));
vi.mock("@/lib/api", async (original) => {
  const reads = (by: string) => {
    const say = async (what: string, answer: () => unknown) => {
      server.asked.push(`${by}${what}`);
      const it = answer();
      return it instanceof Error ? Promise.reject(it) : it;
    };
    return {
      whose: () => say("whose", () => server.whose),
      getBook: async (id: string) => {
        await server.held;
        return say(`book ${id}`, () => server.book);
      },
      listEditions: async () => {
        await server.heldList;
        return say("editions", () => server.editions);
      },
      getEdition: (id: string) => say(`edition ${id}`, () => server.parts[id] ?? server.edition),
      loadPage: (id: string, n: number) => say(`page ${id}:${n}`, () => server.wrongPages ?? ({ page_number: n, status: server.failed.includes(n) ? "failed" : "accepted", svg: `<svg id="p${n}"/>`, panels: [], error: null })),
    };
  };
  return { ...(await original<typeof import("@/lib/api")>()), ...reads(""), withLink: (link: string) => reads(`${link === "sEcret_link-0123456789abcdefghijklmnopqrstu" ? "LINK" : "?"} `) };
});

const gone = () => new ApiError("Nothing is here.", 404);
const lost = () => new ApiError("Can't reach PanelSummary.", 0);
const book = (over: Partial<BookDetail> = {}) => ({ id: B, title: "Four Tales", mine: false, visibility: "public", owner_handle: "writer", saved: false, can_make: false, sections: [], ...over }) as unknown as BookDetail;
const pages = (n: number, not: number[] = []) => ((server.failed = not), Array.from({ length: n }, (_, i) => ({ page_number: i + 1, status: not.includes(i + 1) ? "failed" : "accepted" })) as unknown as EditionDetail["pages"]);
const EDITION = { id: "e1", book_id: B, status: "complete", page_total: 4, pages: pages(4) } as unknown as EditionDetail;
const GUEST: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: true, refresh: async () => {} };
const MEMBER: MeState = { ...GUEST, user: { id: "u1", role: "member" } as MeUser };
const KNOWN = { title: "Four Tales", maker: "writer" };
const PUBLIC: SharedView = { page: 1, book: KNOWN, signedIn: false };
const SECRET: SharedView = { ...PUBLIC, link: LINK };

let site: ReturnType<typeof addressed>;
let replaced: string[];
let popped: () => void;
let doc: { title: string };
const at = (address: string) => {
  site = addressed(address);
  replaced = [];
  const { replaceState } = site.history;
  site.history.replaceState = (state, _, to) => (replaced.push(`${JSON.stringify(state)} ${new URL(String(to), "http://site.test").pathname}${new URL(String(to), "http://site.test").search}`), replaceState(state, "", to));
  const page = emptyPage({ window: { ...site, addEventListener: (type: string, run: () => void) => void (type === "popstate" && (popped = run)) } });
  doc = page.document as unknown as { title: string };
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("HTMLElement", class {});
};
const open = (shared: SharedView | null = PUBLIC, person: MeState = GUEST) => {
  const s = stage(Reader, { bookId: B, shared: shared ?? undefined }, [[MeContext, person]]);
  const press = async (label: string) => {
    (s.all("button").find((b) => b.props["aria-label"] === label)!.props.onClick as () => void)();
    await s.settle();
  };
  return {
    ...s,
    strip: () => s.props(SharedStrip),
    /** The reader is on the screen: not held back until it is known who looks. */
    seen: () => !s.all("div").some((d) => /held/.test(String(d.props.className))),
    words: () => s.all("p").map((p) => p.props.children).flat().filter((x) => typeof x === "string"),
    ways: () => s.all(Link).map((l) => l.props.href),
    counter: () => String(s.all("div").find((d) => d.props["aria-roledescription"] === "manga page")?.props["aria-label"]),
    art: () => elementsWith(s.tree(), "svg").map((e) => e.props.svg),
    next: () => press("Next page"),
    prev: () => press("Previous page"),
  };
};

beforeEach(() => {
  Object.assign(server, { book: book(), editions: [{ id: "e1", pages_accepted: 4 }], edition: EDITION, parts: {}, whose: { book_id: B, card: "c4rd" }, asked: [], failed: [], wrongPages: null, query: "", held: null, heldList: null });
  at(`/m/${B}`);
  return () => vi.unstubAllGlobals();
});

describe("who shared it", () => {
  it("says so, in the words of the frame", () => {
    const html = renderToStaticMarkup(<SharedStrip title="Four Tales" maker="writer" />);
    expect(html.replace(/<[^>]*>/g, "")).toBe("@writer shared Four Tales with youRead the feed");
    expect(html).toContain('role="note"');
    expect(html).toContain('href="/feed"');
    expect(renderToStaticMarkup(<SharedStrip title={"<img src=x>&"} maker="writer" />)).toContain("&lt;img src=x&gt;&amp;");
  });

  it("a visitor without a session reads it at once, and nothing changes when the book has answered", async () => {
    const s = open();
    await s.settle();
    expect(s.history(SharedStrip).length).toBeGreaterThan(1);
    for (const drawn of s.history(SharedStrip)) expect(drawn).toEqual(KNOWN);
    expect(s.seen()).toBe(true);
  });

  it("a person with a session sees nothing before it is known whether they made it: then all of it at once", async () => {
    let answer = () => {};
    server.held = new Promise((r) => (answer = r));
    const s = open({ ...PUBLIC, signedIn: true }, MEMBER);
    await s.settle();
    expect([s.seen(), s.strip()]).toEqual([false, undefined]);
    answer();
    await s.settle();
    expect([s.seen(), s.strip()]).toEqual([true, KNOWN]);
  });

  it("the maker never sees it, wherever they open it from", async () => {
    server.book = book({ mine: true });
    for (const shared of [{ ...PUBLIC, signedIn: true }, { ...PUBLIC, signedIn: true, book: null }, { ...SECRET, signedIn: true }]) {
      const s = open(shared, MEMBER);
      await s.settle();
      expect([s.seen(), s.history(SharedStrip)]).toEqual([true, []]);
    }
  });

  it("a book that is slow to answer does not keep the page from them for long; what comes late waits for the next page, so nothing moves", async () => {
    let answer = () => {};
    server.held = new Promise((r) => (answer = r));
    const s = open({ ...PUBLIC, signedIn: true }, MEMBER);
    await s.settle();
    site.later(1000);
    await s.settle();
    expect(s.seen()).toBe(false);
    site.later(2000);
    await s.settle();
    expect([s.seen(), s.strip(), s.props(CardMenu), s.art()]).toEqual([true, undefined, undefined, ['<svg id="p1"/>']]);
    await s.next();
    answer();
    await s.settle();
    expect([s.strip(), s.props(CardMenu)]).toEqual([undefined, undefined]);
    await s.next();
    expect([s.strip(), s.props(CardMenu)?.bookId]).toEqual([KNOWN, B]);
    await s.prev();
    await s.prev();
    expect(s.strip()).toEqual(KNOWN);
  });

  it("the end of the manga is a turn too: one of a single page has no other", async () => {
    server.edition = { ...EDITION, page_total: 1, pages: pages(1) };
    let answer = () => {};
    server.held = new Promise((r) => (answer = r));
    const s = open({ ...PUBLIC, signedIn: true }, MEMBER);
    await s.settle();
    site.later(2000);
    await s.settle();
    answer();
    await s.settle();
    expect([s.seen(), s.strip(), s.props(CardMenu)]).toEqual([true, undefined, undefined]);
    await s.next();
    expect([!!s.props(Fin), s.strip(), s.props(CardMenu)?.bookId]).toEqual([true, KNOWN, B]);
  });

  it("and one that answered in time stays as it is", async () => {
    const s = open({ ...PUBLIC, signedIn: true }, MEMBER);
    await s.settle();
    site.later();
    await s.settle();
    expect([s.seen(), s.strip()]).toEqual([true, KNOWN]);
  });

  it("where the web server knew nothing, the book says it", async () => {
    const s = open({ ...PUBLIC, book: null });
    expect([s.seen(), s.strip()]).toEqual([false, undefined]);
    await s.settle();
    expect([s.seen(), s.strip()]).toEqual([true, KNOWN]);
  });

  it("a book that does not answer holds nothing back, and a maker without a name is not named", async () => {
    server.book = lost();
    const s = open({ ...PUBLIC, signedIn: true }, MEMBER);
    await s.settle();
    expect([s.seen(), s.strip()]).toEqual([true, undefined]);
    server.book = book({ owner_handle: null });
    const t = open({ ...PUBLIC, book: { title: "Four Tales", maker: null } });
    await t.settle();
    expect([t.seen(), t.history(SharedStrip)]).toEqual([true, []]);
  });

  it("the reader of the book page has none of this", async () => {
    at(`/books/${B}/read`);
    const s = open(null);
    expect(s.seen()).toBe(true);
    await s.settle();
    expect(s.history(SharedStrip)).toEqual([]);
  });
});

describe("the page and the address of a public manga", () => {
  it("the address follows the page, in the same entry, and page 1 is the manga itself", async () => {
    const s = open();
    await s.settle();
    expect(replaced).toEqual([]);
    await s.next();
    await s.next();
    await s.prev();
    await s.prev();
    expect(replaced).toEqual([`null /m/${B}/2`, `null /m/${B}/3`, `null /m/${B}/2`, `null /m/${B}`]);
  });

  it("keeps what else stands in the address, and asks nothing of it", async () => {
    server.query = "back=save0a1b2c3d&edition=other&page=4";
    at(`/m/${B}/2?${server.query}`);
    const s = open({ ...PUBLIC, page: 2 });
    await s.settle();
    expect([replaced, s.counter()]).toEqual([[], "Page 2 of 4"]);
    expect(server.asked).not.toContain("edition other");
    await s.next();
    expect(replaced).toEqual([`null /m/${B}/3?${server.query}`]);
  });

  it("opens the newest edition that has a drawn page", async () => {
    server.editions = [{ id: "e9", pages_accepted: 0 }, { id: "e1", pages_accepted: 4 }, { id: "e0", pages_accepted: 9 }];
    const s = open();
    await s.settle();
    expect(server.asked).toContain("edition e1");
    expect(server.asked.filter((a) => /edition e[90]/.test(a))).toEqual([]);
  });

  describe("the edition that the feed and the preview picture are of", () => {
    const opened = () => server.asked.filter((a) => /edition e/.test(a)).map((a) => a.split("edition ")[1]);
    beforeEach(() => {
      // a newer one is being drawn: page 2 is there already, page 1 is not
      server.editions = [{ id: "e9", pages_accepted: 1 }, { id: "e1", pages_accepted: 4 }];
    });

    it("is the one that opens, as the book names it, for everybody", async () => {
      for (const mine of [false, true]) {
        server.book = book({ feed_edition_id: "e1", mine });
        for (const [shared, person] of [[PUBLIC, GUEST], [SECRET, GUEST], [{ ...PUBLIC, book: null, signedIn: true }, MEMBER]] as const) {
          server.asked = [];
          await open(shared, person).settle();
          expect(opened()).toEqual(["e1"]);
        }
      }
    });

    it("without one, or with one that is not in the list, it is the newest that has a drawn page", async () => {
      for (const feed_edition_id of [undefined, null, "e5", "x"]) {
        server.book = book({ feed_edition_id });
        server.asked = [];
        await open().settle();
        expect(opened(), String(feed_edition_id)).toEqual(["e9"]);
      }
    });

    it("a book that does not answer, or not soon, keeps nobody waiting, and nothing changes when it answers late", async () => {
      server.book = lost();
      await open().settle();
      expect(opened()).toEqual(["e9"]);
      let answer = () => {};
      server.held = new Promise((r) => (answer = r));
      server.book = book({ feed_edition_id: "e1" });
      server.asked = [];
      const s = open();
      await s.settle();
      expect(opened()).toEqual([]);
      site.later(2000);
      await s.settle();
      expect([opened(), s.art()]).toEqual([["e9"], ['<svg id="p1"/>']]);
      answer();
      await s.settle();
      expect(opened()).toEqual(["e9"]);
    });

    it("also on a slow line: the wait for the book begins when the list is there, so an answer that came before the list counts", async () => {
      let bookIsHere = () => {};
      let listIsHere = () => {};
      server.held = new Promise((r) => (bookIsHere = r));
      server.heldList = new Promise((r) => (listIsHere = r));
      server.book = book({ feed_edition_id: "e1" });
      const s = open();
      await s.settle();
      site.later(2000);
      bookIsHere();
      await s.settle();
      expect(opened()).toEqual([]);
      listIsHere();
      await s.settle();
      expect(opened()).toEqual(["e1"]);
    });

    it("the book page's reader still opens the newest of all, and waits for no book", async () => {
      server.editions = [{ id: "e9", pages_accepted: 0 }, { id: "e1", pages_accepted: 4 }];
      server.book = book({ feed_edition_id: "e1" });
      server.held = new Promise(() => {});
      at(`/books/${B}/read`);
      await open(null).settle();
      expect(opened()).toEqual(["e9"]);
    });
  });

  describe("the part that the address names", () => {
    const PART = "76543210fedcba9876543210";
    const opened = () => server.asked.filter((a) => /edition /.test(a)).map((a) => a.split("edition ")[1]);
    const part = (over: Partial<EditionDetail> = {}) => ({ ...EDITION, id: PART, page_total: 18, pages: pages(3), ...over }) as EditionDetail;
    beforeEach(() => {
      server.parts = { [PART]: part() };
      server.book = book({ feed_edition_id: "e1" });
    });

    it("opens, for a guest, a member, the maker and who has the link, and is asked for once", async () => {
      for (const [mine, shared, person] of [[false, PUBLIC, GUEST], [false, { ...PUBLIC, signedIn: true }, MEMBER], [true, { ...PUBLIC, book: null, signedIn: true }, MEMBER], [false, SECRET, GUEST]] as const) {
        server.book = book({ mine, feed_edition_id: "e1" });
        server.asked = [];
        const s = open({ ...shared, part: PART }, person);
        await s.settle();
        expect([opened(), s.art(), s.counter()]).toEqual([[PART], ['<svg id="p1"/>'], "Page 1 of 18"]);
        expect(server.asked.filter((a) => /page /.test(a)).every((a) => a.includes(`page ${PART}:`))).toBe(true);
      }
    });

    it("stays in the address while one turns pages, and Back finds the page in it", async () => {
      at(`/m/${B}/2?part=${PART}`);
      const s = open({ ...PUBLIC, page: 2, part: PART });
      await s.settle();
      await s.next();
      await s.prev();
      await s.prev();
      expect(replaced).toEqual([`null /m/${B}/3?part=${PART}`, `null /m/${B}/2?part=${PART}`, `null /m/${B}?part=${PART}`]);
      site.go(`/m/${B}/3?part=${PART}`);
      popped();
      await s.settle();
      expect([s.counter(), opened()]).toEqual(["Page 3 of 18", [PART]]);
    });

    it("another book's, one that this person may not read and one without its first page are as none: the one in the feed opens", async () => {
      for (const [what, other] of [
        ["another book's", part({ book_id: "f".repeat(24) })],
        ["not to be read, or unknown", gone()],
        ["page 1 is not drawn", part({ pages: pages(3, [1]) })],
        ["no page yet", part({ pages: [] })],
      ] as const) {
        for (const shared of [PUBLIC, SECRET]) {
          pages(4);
          server.parts = { [PART]: other };
          server.asked = [];
          const s = open({ ...shared, part: PART });
          await s.settle();
          expect([opened(), s.counter(), s.words().includes("This manga is not here.")], what).toEqual([[PART, "e1"], "Page 1 of 4", false]);
          expect(server.asked.filter((a) => a.includes(`page ${PART}`)), what).toEqual([]);
        }
      }
    });

    it("opens no manga that is closed", async () => {
      server.book = server.editions = gone();
      const s = open({ page: 1, book: null, signedIn: false, part: PART });
      await s.settle();
      expect(s.words()).toContain("This manga is not here.");
      expect(s.art()).toEqual([]);
    });

    it("nobody can say whether it is one: it does not open another in its place", async () => {
      server.parts = { [PART]: lost() };
      const s = open({ ...PUBLIC, part: PART });
      await s.settle();
      expect([opened(), s.words()]).toEqual([[PART], ["The manga could not be loaded. Try again in a minute."]]);
    });

    it("a page that it does not have is its page 1", async () => {
      at(`/m/${B}/4?part=${PART}`);
      const s = open({ ...PUBLIC, page: 4, part: PART });
      await s.settle();
      expect([s.counter(), replaced, opened()]).toEqual(["Page 1 of 18", [`null /m/${B}?part=${PART}`], [PART]]);
    });

    it("is what the address says: once, and as a part can be", () => {
      const start = (query: string) => {
        server.query = query;
        return stage(SharedReader, { bookId: B, asked: 1, page: 1, book: KNOWN, signedIn: false }).props(Reader)?.shared?.part;
      };
      expect(start(`x=1&part=${PART}`)).toBe(PART);
      for (const query of ["", "part=", `part=${PART}&part=${PART}`, `part=${PART}0`, `Part=${PART}`, `edition=${PART}`]) expect(start(query), query).toBeNull();
    });
  });

  it("a page that is not there or not drawn is page 1, also where the web server could not say so", async () => {
    server.edition = { ...EDITION, pages: pages(4, [3]) };
    for (const page of [99, 3]) {
      at(`/m/${B}/${page}`);
      const s = open({ ...PUBLIC, page });
      await s.settle();
      expect([s.counter(), site.location.pathname]).toEqual(["Page 1 of 4", `/m/${B}`]);
      expect(replaced).toEqual([`null /m/${B}`]);
    }
  });

  it("a page that could not be drawn is still passed on the way through", async () => {
    server.edition = { ...EDITION, pages: pages(4, [3]) };
    const s = open({ ...PUBLIC, page: 2 });
    await s.settle();
    await s.next();
    expect(s.counter()).toBe("Page 3 of 4");
  });

  it("Back to an entry with another page shows that page", async () => {
    const s = open();
    await s.settle();
    await s.next();
    site.go(`/m/${B}/4`);
    popped();
    await s.settle();
    expect(s.counter()).toBe("Page 4 of 4");
    site.go(`/m/${B}`);
    popped();
    await s.settle();
    expect(s.counter()).toBe("Page 1 of 4");
  });

  it("Back from another page opens the page of the address: the web server's answer is kept, and is of the first visit", async () => {
    const start = (now: string, asked: number, page: number) => {
      at(now);
      return stage(SharedReader, { bookId: B, asked, page, book: KNOWN, signedIn: false }).props(Reader)?.shared;
    };
    expect(start(`/m/${B}`, 1, 1)).toEqual({ ...PUBLIC, part: null });
    expect(start(`/m/${B}/3`, 3, 3)?.page).toBe(3);
    expect(start(`/m/${B}/99`, 99, 1)?.page).toBe(1); // the web server knew that it is not drawn
    // the address followed the reader after these
    expect(start(`/m/${B}/3`, 1, 1)?.page).toBe(3);
    expect(start(`/m/${B}/4`, 3, 3)?.page).toBe(4);
    expect(start(`/m/${B}`, 3, 3)?.page).toBe(1);
    expect(start(`/m/${B}/2`, 99, 1)?.page).toBe(2);
  });

  it("the title of the tab is the manga's from the start", async () => {
    server.held = new Promise(() => {});
    await open({ ...PUBLIC, page: 2 }).settle();
    expect(doc.title).toBe("Four Tales, page 2 | PanelSummary");
  });
});

describe("the ways out of a shared page", () => {
  it("lead to the feed, and only the maker's to the book page", async () => {
    for (const shared of [PUBLIC, SECRET]) {
      const s = open(shared);
      await s.settle();
      expect(s.all(Link)[0].props).toMatchObject({ href: "/feed", "aria-label": "Go to the feed" });
      expect(s.ways()).toEqual(["/feed"]);
    }
    server.book = book({ mine: true });
    const own = open({ ...PUBLIC, signedIn: true }, MEMBER);
    await own.settle();
    expect(own.all(Link)[0].props).toMatchObject({ href: `/books/${B}`, "aria-label": "Back to Four Tales" });
  });

  it("the sheet of a page that is not drawn has the same way", async () => {
    server.edition = { ...EDITION, pages: pages(4, [2]) };
    const s = open();
    await s.settle();
    await s.next();
    expect(s.props(PageState)?.way).toEqual({ href: "/feed", says: "Go to the feed" });
  });

  it("a manga that is not here says so, with the feed under it", async () => {
    server.book = server.editions = gone();
    const s = open({ page: 1, book: null, signedIn: false });
    await s.settle();
    expect(s.words()).toEqual(expect.arrayContaining(["This manga is not here.", "The link may be old, or the manga was made private or removed."]));
    expect([s.ways(), s.all(Link)[0].props.children, s.history(SharedStrip)]).toEqual([["/feed"], "Go to the feed", []]);
  });

  it("a connection that dropped while it opened: Reload stands beside the way to the feed, and nowhere else", async () => {
    server.editions = lost();
    let reloaded = 0;
    for (const shared of [PUBLIC, SECRET]) {
      const s = open(shared);
      Object.assign(window.location, { reload: () => reloaded++ });
      await s.settle();
      expect([s.words(), s.ways()]).toEqual([["The manga could not be loaded. Try again in a minute."], ["/feed"]]);
      const [button, ...more] = s.all("button");
      expect([button.props.children, more]).toEqual(["Reload", []]);
      (button.props.onClick as () => void)();
    }
    expect(reloaded).toBe(2);
    server.book = server.editions = gone();
    const none = open({ page: 1, book: null, signedIn: false });
    await none.settle();
    expect([none.words().includes("This manga is not here."), none.all("button")]).toEqual([true, []]);
  });

  it("the menu that reports it knows the link, and Save from there comes back to the manga in the feed", async () => {
    const s = open(SECRET);
    await s.settle();
    expect(s.props(CardMenu)).toMatchObject({ bookId: B, link: LINK });
    for (let i = 0; i < 4; i++) await s.next();
    const save = (x: typeof s) => elementsWith(x.props(Fin)!.save, "bookId")[0].props as unknown as Parameters<typeof SaveButton>[0];
    expect(save(s).next).toBe(`/feed?book=${B}`);
    const t = open(PUBLIC);
    await t.settle();
    for (let i = 0; i < 4; i++) await t.next();
    expect([t.props(CardMenu)?.link, save(t).next]).toEqual([undefined, undefined]);
  });
});

describe("a secret link", () => {
  beforeEach(() => at(`/s/${LINK}`));

  it("goes with every question, and the address stays as it is", async () => {
    const s = open(SECRET);
    await s.settle();
    await s.next();
    await s.next();
    popped();
    await s.settle();
    expect(s.counter()).toBe("Page 3 of 4");
    expect(new Set(server.asked.map((a) => a.split(" ")[0]))).toEqual(new Set(["LINK"]));
    expect(server.asked).toEqual(expect.arrayContaining(["LINK whose", `LINK book ${B}`, "LINK editions", "LINK edition e1", "LINK page e1:1", "LINK page e1:3"]));
    expect([replaced, site.location.pathname]).toEqual([[], `/s/${LINK}`]);
  });

  it("turned off while it is read: the next page and the one before are not here, though they were fetched ahead", async () => {
    for (const turn of ["next", "prev"] as const) {
      Object.assign(server, { whose: { book_id: B }, book: book({ visibility: "private" }), edition: EDITION });
      const s = open(SECRET);
      await s.settle();
      await s.next();
      expect(s.art()).toEqual(['<svg id="p2"/>']);
      // the pages themselves still answer, as they do from the page's own store
      Object.assign(server, { whose: gone(), book: gone(), edition: gone() });
      await s[turn]();
      expect(s.words(), turn).toContain("This manga is not here.");
      expect([s.art(), s.ways()], turn).toEqual([[], ["/feed"]]);
      // and it stays so: nothing on that screen turns a page
      expect(s.all("button")).toEqual([]);
    }
  });

  it("a page that is here already is drawn at once: the question whether the link is still on goes beside it", async () => {
    const s = open(SECRET);
    await s.settle();
    server.whose = new Promise(() => {});
    await s.next();
    expect([s.counter(), s.art(), s.props(PageState)]).toEqual(["Page 2 of 4", ['<svg id="p2"/>'], undefined]);
    expect(server.asked.filter((a) => a === "LINK whose")).toHaveLength(2);
  });

  it("the answer that it was turned off takes the page away, however late it comes", async () => {
    const s = open(SECRET);
    await s.settle();
    let answer = () => {};
    server.whose = new Promise((_, no) => (answer = () => no(gone())));
    await s.next();
    server.whose = { book_id: B };
    await s.next();
    expect(s.art()).toEqual(['<svg id="p3"/>']);
    answer();
    await s.settle();
    expect(s.words()).toContain("This manga is not here.");
    expect([s.art(), s.ways()]).toEqual([[], ["/feed"]]);
  });

  it("turned off while the manga is public by now: it is not here either, as for whoever opens the link anew", async () => {
    const s = open(SECRET);
    await s.settle();
    server.whose = gone();
    await s.next();
    expect(s.words()).toContain("This manga is not here.");
    expect(s.ways()).toEqual(["/feed"]);
  });

  it("an answer that is lost is asked for once more, and costs nothing: on a train the pages that are here can be read", async () => {
    const s = open(SECRET);
    await s.settle();
    server.whose = lost();
    await s.next();
    expect(s.art()).toEqual(['<svg id="p2"/>']);
    const asked = server.asked.length;
    site.later();
    await s.settle();
    expect(server.asked.slice(asked)).toEqual(["LINK whose"]);
    site.later();
    await s.settle();
    expect(server.asked.slice(asked)).toEqual(["LINK whose"]);
    expect([s.art(), s.props(PageState)]).toEqual([['<svg id="p2"/>'], undefined]);
  });

  it("turned off at the second question, it is not here", async () => {
    const s = open(SECRET);
    await s.settle();
    server.whose = lost();
    await s.next();
    server.whose = gone();
    site.later();
    await s.settle();
    expect(s.words()).toContain("This manga is not here.");
  });

  it("a page that is not here yet: turned off it is not here, and lost it could not be loaded", async () => {
    for (const [wrong, says, sheet] of [[gone, true, undefined], [lost, false, "Can't reach PanelSummary."]] as const) {
      Object.assign(server, { whose: { book_id: B }, book: book({ visibility: "private" }), edition: EDITION, wrongPages: null });
      const s = open(SECRET);
      await s.settle();
      Object.assign(server, { whose: wrong(), book: wrong(), edition: wrong(), wrongPages: wrong() });
      await s.next();
      expect([s.words().includes("This manga is not here."), s.props(PageState)?.error, s.art()]).toEqual([says, sheet, []]);
    }
  });

  describe("opened again", () => {
    const visit = async (type: string) => {
      vi.stubGlobal("performance", { getEntriesByType: (what: string) => (what === "navigation" ? [{ type }] : []) });
      at(`/s/${LINK}`);
      Object.assign(site, { localStorage: kept });
      Object.assign(window, { localStorage: kept });
      const s = open(SECRET);
      await s.settle();
      return s;
    };
    let store: Map<string, string>;
    const kept = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    beforeEach(() => void (store = new Map()));

    it("by the reload that the reader asks for, or by Back: at the page that was wanted, which the address does not say", async () => {
      const s = await visit("navigate");
      await s.next();
      server.wrongPages = lost();
      await s.next();
      expect(s.props(PageState)?.error).toBe("Can't reach PanelSummary.");
      server.wrongPages = null;
      for (const type of ["reload", "back_forward"]) {
        server.asked = [];
        const again = await visit(type);
        expect([again.counter(), again.art()], type).toEqual(["Page 3 of 4", ['<svg id="p3"/>']]);
        expect(server.asked, type).not.toContain("LINK page e1:1");
      }
      expect([...store.keys()].join()).not.toContain(LINK);
    });

    it("from the chat: at page 1", async () => {
      store.set("ps:last-page:e1", "3");
      expect((await visit("navigate")).counter()).toBe("Page 1 of 4");
    });

    it("a page that is not drawn or not there (any more) is page 1", async () => {
      server.edition = { ...EDITION, pages: pages(4, [3]) };
      for (const n of ["3", "99"]) {
        store.set("ps:last-page:e1", n);
        expect((await visit("reload")).counter(), n).toBe("Page 1 of 4");
      }
    });

    it("the page that a public address names counts, whatever was read before", async () => {
      store.set("ps:last-page:e1", "3");
      vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }] });
      at(`/m/${B}/2`);
      Object.assign(window, { localStorage: kept });
      const s = open({ ...PUBLIC, page: 2 });
      await s.settle();
      expect(s.counter()).toBe("Page 2 of 4");
    });
  });

  it("keeps the part of its address too, and is opened again at the page of that part", async () => {
    const PART = "76543210fedcba9876543210";
    at(`/s/${LINK}?part=${PART}`);
    server.parts = { [PART]: { ...EDITION, id: PART } };
    const store = new Map([[`ps:last-page:${PART}`, "3"], ["ps:last-page:e1", "2"]]);
    Object.assign(window, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload" }] });
    const s = open({ ...SECRET, part: PART });
    await s.settle();
    expect(s.counter()).toBe("Page 3 of 4");
    await s.next();
    expect([replaced, site.location.search]).toEqual([[], `?part=${PART}`]);
    expect(new Set(server.asked.map((a) => a.split(" ")[0]))).toEqual(new Set(["LINK"]));
  });

  it("the plain reader asks nothing about a link", async () => {
    at(`/m/${B}`);
    const s = open();
    await s.settle();
    await s.next();
    expect(server.asked.filter((a) => /whose|LINK/.test(a))).toEqual([]);
  });
});
