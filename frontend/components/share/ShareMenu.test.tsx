import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, API_URL, type BookDetail } from "@/lib/api";
import { addressed, elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { Button, Starburst } from "@/components/ui";
import { SvgPage } from "@/components/SvgPage";
import { Modal } from "@/components/account/Modal";
import { Preview, SendLink, ShareMenu, type ShareMenuProps } from "./ShareMenu";

const B = "0123456789abcdef01234567";
/** The part that is on the page behind. */
const PART = "76543210fedcba9876543210";
const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
const NEW_LINK = LINK.replace("sEcret", "nEw___");
const no = (status: number) => new ApiError("x", status);

/** The server: one manga, its link, and what goes wrong. */
const server = vi.hoisted(() => ({
  book: null as unknown as Record<string, unknown>,
  asked: [] as string[],
  /** What the next questions of a kind end with, in order: an error, or null for a true answer. `did`: it was done before the answer was lost. */
  next: {} as Record<string, ({ error: unknown; did?: boolean } | null)[]>,
  user: { id: "me" } as { id: string } | null | "lost",
  link: null as string | null,
  held: null as Promise<void> | null,
  undrawn: [] as string[],
}));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => {
  const real = await original<typeof import("@/lib/api")>();
  const say = async <T,>(what: string, as: string, answer: () => T): Promise<T> => {
    server.asked.push(what);
    const wrong = server.next[as]?.shift();
    await server.held;
    if (wrong?.did) answer();
    if (wrong) throw wrong.error;
    return answer();
  };
  const there = () => {
    if (!server.book) throw new real.ApiError("x", 404);
    return { ...server.book, link: server.link };
  };
  return {
    ...real,
    askSecret: (id: string) => say(`book ${id}`, "book", there),
    setLink: (id: string, on: boolean) =>
      say(`link ${id} ${on ? "on" : "off"}`, "link", () => {
        there();
        server.link = on ? (server.link ?? "nEw___" + "_link-0123456789abcdefghijklmnopqrstu") : null;
        return { link: server.link, card: on ? "the-card" : null };
      }),
    withLink: (link: string) => ({
      whose: () =>
        say(`whose ${link}`, "whose", () => {
          if (link !== server.link) throw new real.ApiError("x", 404);
          return { book_id: "b", card: "the-card" };
        }),
    }),
    getMe: async () => {
      if (server.user === "lost") throw new real.ApiError("x", 0);
      return { user: server.user };
    },
    loadPage: (edition: string, page: number) => say(`page ${edition} ${page}`, "page", () => ({ svg: server.undrawn.includes(edition) ? null : `<svg id="${edition}"/>` })),
  };
});
const me = vi.hoisted(() => ({ refresh: vi.fn(async () => undefined), role: "member" }));
vi.mock("@/lib/me", async (original) => ({ ...(await original<typeof import("@/lib/me")>()), useMe: () => ({ status: "ready", user: { id: "me", role: me.role }, refresh: me.refresh }) }));
const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock("@/lib/hooks", async (original) => ({ ...(await original<typeof import("@/lib/hooks")>()), useReducedMotion: () => motion.reduced }));

const book = (over: Partial<BookDetail> = {}): ShareMenuProps["book"] => ({ id: B, title: "Four Tales", author: "Hans Christian Andersen", owner_handle: "writer", visibility: "public", mine: true, title_for_others: over.title ?? "Four Tales", feed_edition_id: "e1", ...over });
const PRIVATE = book({ visibility: "private" });

beforeEach(() => {
  Object.assign(server, { book: { id: B, visibility: "private", mine: true, hidden: false }, asked: [], next: {}, user: { id: "me" }, link: null, held: null, undrawn: [] });
  me.refresh.mockClear();
  me.role = "member";
  motion.reduced = false;
  back.clear();
  const site = addressed(`/books/${B}`);
  Object.assign(site.location, { origin: "https://site.test", host: "site.test" });
  const heard = { addEventListener: (type: string, run: () => void) => void (type === "focus" && back.add(run)), removeEventListener: (_: string, run: () => void) => void back.delete(run) };
  vi.stubGlobal("window", emptyPage({ window: { ...site, ...heard } }).window);
  vi.stubGlobal("document", emptyPage().document);
});
/** Who listens for the window to get the focus back. */
const back = new Set<() => void>();
afterEach(() => vi.unstubAllGlobals());

/** The menu's own small parts, which hold no state, are drawn too: the stage draws the menu only. */
const small = (x: unknown): unknown => {
  const el = x as ReactElement | null;
  return el && typeof el === "object" && typeof el.type === "function" && ["Line", "Choice"].includes(el.type.name) ? (el.type as (p: unknown) => unknown)(el.props) : x;
};
const partsOf = (tree: unknown, tag: string): ReactElement<Record<string, unknown>>[] => {
  const x = small(tree) as ReactElement<Record<string, unknown>> | unknown[] | null;
  if (Array.isArray(x)) return x.flatMap((y) => partsOf(y, tag));
  if (!x || typeof x !== "object" || !("props" in x)) return [];
  return [...(x.type === tag ? [x] : []), ...("data-reserve" in x.props ? [] : partsOf(x.props.children, tag))];
};
const wordsOf = (raw: unknown): string => {
  const x = small(raw);
  if (typeof x === "string" || typeof x === "number") return `${x}`;
  if (Array.isArray(x)) return x.map(wordsOf).join("");
  const el = x as ReactElement<{ children?: ReactNode; "aria-hidden"?: unknown }> | null;
  // what only holds a place is not read, and neither is what a screen reader skips
  return el && typeof el === "object" && el.props && !el.props["aria-hidden"] ? `${wordsOf(el.props.children)} ` : "";
};

function open(over: Partial<ShareMenuProps> = {}) {
  const onClose = vi.fn();
  const onChange = vi.fn();
  const focused: string[] = [];
  const viewed: string[] = [];
  const node = (what: string) => ({ focus: () => void focused.push(what), scrollIntoView: () => void viewed.push(what), closest: () => (/keep|"off/.test(what) ? node("the words about turning it off") : null) });
  const props: ShareMenuProps = { book: PRIVATE, part: PART, onClose, onChange, ...over };
  const s = stage(ShareMenu, props, [], () => ({ querySelector: (what: string) => node(what), closest: () => node("dialog") }));
  // what holds a place for later is not what the menu shows
  const shown = <Q,>(type: (props: Q) => ReactNode): Q | undefined => {
    const held = new Set(elementsWith(s.tree(), "data-reserve").flatMap((r) => elementsWith([r.props.children], "url").map((e) => e.props)));
    return s.all(type).map((e) => e.props as Q).find((p) => !held.has(p as never));
  };
  const button = (label: string) => s.all(Button).map((b) => b.props as unknown as Parameters<typeof Button>[0]).find((b) => wordsOf(b.children).trim() === label);
  return {
    ...s,
    onClose,
    onChange,
    focused,
    viewed,
    sent: () => shown(SendLink),
    preview: () => s.props(Preview)!,
    button,
    async press(label: string) {
      button(label)!.onClick!({} as never);
      s.draw();
    },
    words: () => wordsOf(s.props(Modal)!.children).replace(/\s+/g, " "),
    alert: () => partsOf(s.tree(), "p").filter((p) => p.props.role === "alert").map(wordsOf).join("").trim(),
    told: () => partsOf(s.tree(), "p").filter((p) => p.props.role === "status").map(wordsOf).join("").trim(),
    choices: () => partsOf(s.tree(), "input").filter((i) => i.props.type === "radio"),
    /** The page behind has the book like this now. */
    live: (over: Partial<ShareMenuProps["book"]>) => s.again({ ...props, book: { ...props.book, ...over } }),
    async comeBack() {
      [...back].forEach((run) => run());
      await s.settle();
    },
  };
}
async function opened(over: Partial<ShareMenuProps> = {}) {
  const s = open(over);
  await s.settle();
  return s;
}

describe("a public manga", () => {
  it("shares its normal link to the part that is on the page, with the very picture that a chat gets; nothing is asked", async () => {
    const m = await opened({ book: book() });
    expect(m.props(Modal)!.label).toBe("Share Four Tales");
    expect(m.sent()).toMatchObject({ url: `https://site.test/m/${B}?part=${PART}`, title: "Four Tales" });
    expect(m.preview()).toMatchObject({ src: `${API_URL}/cards/m/${B}.png?part=${PART}`, instead: undefined });
    expect(m.words()).toContain("Public: it also shows in the feed.");
    expect([m.choices().length, server.asked]).toEqual([0, []]);
  });

  it("with a page on the screen that page comes first, and the whole manga is one press away", async () => {
    const m = await opened({ book: book(), page: 3 });
    expect(m.words()).toContain("Whole manga This page (page 3)");
    expect(m.choices().map((c) => c.props.checked)).toEqual([false, true]);
    expect(m.sent()).toMatchObject({ url: `https://site.test/m/${B}/3?part=${PART}`, title: "Four Tales, page 3" });
    expect(m.preview()).toMatchObject({ src: `${API_URL}/cards/m/${B}/3.png?part=${PART}`, page: 3, instead: undefined });
    (m.choices()[0].props.onChange as () => void)();
    m.draw();
    expect(m.sent()).toMatchObject({ url: `https://site.test/m/${B}?part=${PART}`, title: "Four Tales" });
    expect(m.preview()).toMatchObject({ src: `${API_URL}/cards/m/${B}.png?part=${PART}` });
  });

  it("on page 1 there is no choice: both would be the same link", async () => {
    const m = await opened({ book: book(), page: 1 });
    expect([m.choices().length, m.sent()!.url]).toEqual([0, `https://site.test/m/${B}?part=${PART}`]);
  });

  it("where no part is known the link names none", async () => {
    const m = await opened({ book: book(), part: null });
    expect([m.sent()!.url, m.preview().src]).toEqual([`https://site.test/m/${B}`, `${API_URL}/cards/m/${B}.png`]);
  });
});

describe("a private manga of one's own", () => {
  it("has no link before somebody makes one: opening the menu only asks", async () => {
    const m = await opened({ page: 3 });
    expect(server.asked).toEqual([`book ${B}`]);
    expect(m.words()).toContain("This manga is private. Only you, the site owner and people with this link can read it. It never shows in the feed.");
    expect(m.words()).toContain("There is no link yet, so only you and the site owner can open it.");
    expect(m.words()).not.toContain("Public");
    expect([m.sent(), m.choices().length]).toEqual([undefined, 0]);
    // the picture place shows the manga's own first page: no picture is made for a link that is not there
    expect(m.preview()).toMatchObject({ src: null, instead: [PART, "e1"], page: 1 });
  });

  it("of the site owner's own nobody else is named: there is none", async () => {
    me.role = "owner";
    const m = await opened();
    expect(m.words()).toContain("This manga is private. Only you and people with this link can read it. It never shows in the feed.");
    expect(m.words()).toContain("There is no link yet, so only you can open it.");
    expect(m.words()).not.toContain("site owner");
  });

  it("the press makes it, and the page behind is told", async () => {
    const m = await opened();
    await m.press("Make a secret link");
    expect(m.button("Making the link")!.loading).toBe(true);
    await m.settle();
    expect(server.asked).toEqual([`book ${B}`, `link ${B} on`]);
    expect(m.sent()).toMatchObject({ url: `https://site.test/s/${NEW_LINK}?part=${PART}`, title: "Four Tales" });
    expect(m.preview()).toMatchObject({ src: `${API_URL}/cards/s/the-card.png?part=${PART}`, instead: undefined });
    expect([m.told(), m.focused.at(-1), m.onChange.mock.calls.length]).toEqual(["The secret link is ready.", '[data-share="copy"]', 1]);
  });

  it("two presses at once make one request", async () => {
    const m = await opened();
    const press = m.button("Make a secret link")!.onClick!;
    press({} as never);
    press({} as never);
    await m.settle();
    expect(server.asked.filter((a) => a.startsWith("link"))).toHaveLength(1);
  });

  it("with a link shows it at once, and its picture when the server has said which", async () => {
    server.link = LINK;
    const m = open();
    expect([m.sent(), m.preview().src]).toEqual([undefined, undefined]);
    await m.settle();
    expect(server.asked).toEqual([`book ${B}`, `whose ${LINK}`]);
    expect(m.sent()!.url).toBe(`https://site.test/s/${LINK}?part=${PART}`);
    expect(m.preview().src).toBe(`${API_URL}/cards/s/the-card.png?part=${PART}`);
  });

  it("the picture can't be named: the link works all the same", async () => {
    server.link = LINK;
    server.next.whose = [{ error: no(503) }];
    const m = await opened();
    expect([m.sent()!.url, m.preview().src, m.preview().instead]).toEqual([`https://site.test/s/${LINK}?part=${PART}`, null, undefined]);
  });

  it("a link that was turned off a moment ago in another tab is not shown as a good one", async () => {
    server.link = LINK;
    server.next.whose = [{ error: no(404) }];
    const m = await opened();
    expect([m.sent(), m.alert()]).toEqual([undefined, "We could not tell if there is a secret link."]);
    server.link = null;
    await m.press("Try again");
    await m.settle();
    expect(m.button("Make a secret link")).toBeTruthy();
  });
});

describe("turning the link off", () => {
  const withLink = async (over: Partial<ShareMenuProps> = {}) => {
    server.link = LINK;
    const m = await opened(over);
    server.asked = [];
    return m;
  };

  it("asks once, says what breaks, and keeps the harmless answer where the finger is", async () => {
    const m = await withLink();
    expect(m.words()).toContain("Turning it off breaks every copy of this link you shared. You can make a new one after.");
    await m.press("Turn off this link");
    expect(server.asked).toEqual([]);
    const row = elementsWith(m.tree(), "data-share").map((e) => e.props["data-share"]);
    expect(row.indexOf("keep")).toBeLessThan(row.indexOf("yes"));
    expect([m.focused.at(-1), m.button("Turn off this link")]).toEqual(['[data-share="keep"]', undefined]);
    await m.press("Keep the link");
    expect([server.asked, m.focused.at(-1), !!m.sent()]).toEqual([[], '[data-share="off"]', true]);
  });

  it("on a low screen what comes after a press is brought into view, with the words that belong to it; not when the menu opens", async () => {
    const m = await withLink();
    expect(m.viewed).toEqual([]);
    await m.press("Turn off this link");
    expect(m.viewed).toEqual(["the words about turning it off"]);
    await m.press("Turn it off");
    await m.settle();
    await m.press("Make a secret link");
    await m.settle();
    expect(m.viewed.slice(-2)).toEqual(['[data-share="make"]', '[data-share="copy"]']);
  });

  it("then it is off: no link is shown any more, and the next one is new", async () => {
    const m = await withLink();
    await m.press("Turn off this link");
    await m.press("Turn it off");
    expect(m.button("Turning it off")!.loading).toBe(true);
    await m.settle();
    expect([server.asked, m.sent(), m.told(), m.focused.at(-1), m.onChange.mock.calls.length]).toEqual([[`link ${B} off`], undefined, "The link is off.", '[data-share="make"]', 1]);
    await m.press("Make a secret link");
    await m.settle();
    expect(m.sent()!.url).toBe(`https://site.test/s/${NEW_LINK}?part=${PART}`);
  });

  it("what breaks belongs to the button that breaks it, for a screen reader", async () => {
    const m = await withLink();
    await m.press("Turn off this link");
    const id = (m.button("Turn it off") as unknown as Record<string, string>)["aria-describedby"];
    expect(partsOf(m.tree(), "p").filter((p) => id && p.props.id === id).map((p) => wordsOf(p).trim())).toEqual(["Turning it off breaks every copy of this link you shared. You can make a new one after."]);
  });

  it("while it is on its way the menu stays: whoever pressed it hears whether it worked", async () => {
    const m = await withLink();
    server.next.link = [{ error: no(503) }];
    expect(m.props(Modal)!.busy).toBe(false);
    await m.press("Turn off this link");
    await m.press("Turn it off");
    expect(m.props(Modal)!.busy).toBe(true);
    await m.settle();
    expect([m.props(Modal)!.busy, m.alert(), !!m.sent()]).toEqual([false, "The link is still on. Try again.", true]);
    server.held = new Promise(() => {});
    server.link = null;
    const make = open();
    expect(make.props(Modal)!.busy).toBe(false); // nothing is taken away by a look, nor by Make
  });

  it.each([
    ["refused", [{ error: no(503) }], "Turn off this link"],
    ["done", [], "Make a secret link"],
  ])("%s: the word of the button does not go back before the button goes", async (_, wrong, after) => {
    const m = await withLink();
    server.next.link = wrong;
    await m.press("Turn off this link");
    await m.press("Turn it off");
    const before = m.history(Button).length;
    await m.settle();
    expect(m.button(after)).toBeTruthy();
    const words = m.history(Button).slice(before).map((b) => wordsOf(b.children).trim());
    expect(words).toContain(after);
    expect(words).not.toContain("Turn it off");
  });

  it("a menu that is opened meanwhile (the page was left and is here again) waits for that answer", async () => {
    const m = await withLink();
    let come = () => {};
    server.held = new Promise((r) => (come = r));
    await m.press("Turn off this link");
    await m.press("Turn it off");
    m.leave();
    server.held = null;
    const again = await opened();
    // the look finds a link: it is the one that is being turned off
    expect([again.sent(), again.alert(), server.asked]).toEqual([undefined, "We can't tell yet if the link is off.", [`link ${B} off`, `book ${B}`]]);
    come();
    await again.settle();
    expect([again.sent(), !!again.button("Make a secret link"), server.asked.at(-1)]).toEqual([undefined, true, `book ${B}`]);
  });

  it("while it is on its way nobody can take the link along", async () => {
    const m = await withLink();
    await m.press("Turn off this link");
    await m.press("Turn it off");
    expect(elementsWith(m.tree(), "inert").some((e) => e.props.inert === true && elementsWith([e.props.children], "url").length === 1)).toBe(true);
  });
});

describe("an answer that is refused, late or lost: what is true is asked for, and shown", () => {
  it.each([
    ["refused", { error: no(429) }],
    ["lost", { error: no(0) }],
    ["an error", { error: no(500) }],
  ])("Make, %s: there is still none", async (_, wrong) => {
    const m = await opened();
    server.next.link = [wrong];
    await m.press("Make a secret link");
    await m.settle();
    expect([m.sent(), m.alert(), !!m.button("Make a secret link")]).toEqual([undefined, "Making the link did not work. Try again.", true]);
    await m.press("Make a secret link");
    await m.settle();
    expect([m.sent()!.url, m.alert()]).toEqual([`https://site.test/s/${NEW_LINK}?part=${PART}`, ""]);
  });

  it("Make, done but lost: the link is there", async () => {
    const m = await opened();
    server.next.link = [{ error: no(0), did: true }];
    await m.press("Make a secret link");
    await m.settle();
    expect([m.sent()!.url, m.alert(), m.told()]).toEqual([`https://site.test/s/${NEW_LINK}?part=${PART}`, "", "The secret link is ready."]);
  });

  it("Turn off, refused or lost: the link is still on and says so", async () => {
    server.link = LINK;
    const m = await opened();
    server.next.link = [{ error: no(0) }];
    await m.press("Turn off this link");
    await m.press("Turn it off");
    await m.settle();
    expect([m.sent()!.url, m.alert(), !!m.button("Turn off this link")]).toEqual([`https://site.test/s/${LINK}?part=${PART}`, "The link is still on. Try again.", true]);
  });

  it("Turn off, done but lost: the dead link is gone", async () => {
    server.link = LINK;
    const m = await opened();
    server.next.link = [{ error: no(0), did: true }];
    await m.press("Turn off this link");
    await m.press("Turn it off");
    await m.settle();
    expect([m.sent(), m.told(), m.alert()]).toEqual([undefined, "The link is off.", ""]);
  });

  it("nobody can say: the link is not shown as a good one, and one press asks again", async () => {
    server.link = LINK;
    const m = await opened();
    server.next.link = [{ error: no(0), did: true }];
    server.next.book = [{ error: no(0) }];
    await m.press("Turn off this link");
    await m.press("Turn it off");
    await m.settle();
    expect([m.sent(), m.alert(), m.onChange.mock.calls.length]).toEqual([undefined, "We could not tell if this worked.", 0]);
    await m.press("Try again");
    await m.settle();
    // now it is known, so the page behind is told too
    expect([!!m.button("Make a secret link"), m.alert(), m.onChange.mock.calls.length]).toEqual([true, "", 1]);
  });

  it("nobody can say, and the menu is closed: then the page behind asks for itself", async () => {
    const m = await opened();
    server.next.link = [{ error: no(0) }];
    server.next.book = [{ error: no(0) }];
    await m.press("Make a secret link");
    await m.settle();
    expect(m.onChange).not.toHaveBeenCalled();
    m.props(Modal)!.onClose();
    expect(m.onChange).toHaveBeenCalledTimes(1);
  });

  it("the server does not answer when the menu opens", async () => {
    server.next.book = [{ error: no(0) }];
    const m = await opened();
    expect([m.alert(), m.button("Make a secret link")]).toEqual(["We could not tell if there is a secret link.", undefined]);
  });
});

describe("the manga is not what the page behind took it for", () => {
  it("made public in another tab: its normal link, at the opening and at the press", async () => {
    server.book.visibility = "public";
    const m = await opened({ page: 3 });
    expect([m.sent()!.url, m.words().includes("Public: it also shows in the feed.")]).toEqual([`https://site.test/m/${B}/3?part=${PART}`, true]);
    expect(m.onChange).toHaveBeenCalledTimes(1);

    server.book.visibility = "private";
    const other = await opened();
    server.book.visibility = "public";
    server.next.link = [{ error: no(409) }];
    await other.press("Make a secret link");
    await other.settle();
    expect(other.sent()!.url).toBe(`https://site.test/m/${B}?part=${PART}`);
  });

  it("removed in another tab: it says so, and has no link", async () => {
    server.link = LINK;
    const m = await opened();
    server.book = null as never;
    await m.press("Turn off this link");
    await m.press("Turn it off");
    await m.settle();
    expect([m.sent(), m.alert(), m.button("Make a secret link")]).toEqual([undefined, "This manga is not here any more.", undefined]);
    // the page behind would turn into "not found" and take the menu with these words along: it is told when the menu closes
    expect(m.onChange).not.toHaveBeenCalled();
    m.props(Modal)!.onClose();
    expect([m.onClose.mock.calls.length, m.onChange.mock.calls.length, me.refresh.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it.each([null, { id: "somebody-else" }])("the session has ended, or somebody else is here (%o): a private manga is not there for them either", async (user) => {
    const m = await opened();
    server.book = null as never;
    server.user = user;
    await m.press("Make a secret link");
    await m.settle();
    expect([m.sent(), m.alert(), me.refresh.mock.calls.length, m.onChange.mock.calls.length]).toEqual([undefined, "You are not signed in here any more.", 0, 0]);
    // the page behind becomes that of the person who is here, but only after these words were read
    m.props(Modal)!.onClose();
    expect([me.refresh.mock.calls.length, m.onChange.mock.calls.length]).toEqual([1, 1]);
  });

  it("somebody else is here who may see the manga (the site owner): the link is not theirs", async () => {
    server.book.mine = false;
    const m = await opened();
    expect([m.sent(), m.alert(), m.button("Make a secret link")]).toEqual([undefined, "You are not signed in here any more.", undefined]);
  });

  it("not here, and nobody can say who is asking", async () => {
    server.book = null as never;
    server.user = "lost";
    const m = await opened();
    expect(m.alert()).toBe("We could not tell if there is a secret link.");
  });

  it("hidden by the site owner: no link", async () => {
    server.link = LINK;
    server.book.hidden = true;
    expect((await opened()).alert()).toBe("The site owner hid this manga.");
    me.role = "owner";
    const m = await opened();
    expect([m.alert(), m.sent()]).toEqual(["You hid this manga.", undefined]);
  });
});

/**
 * A PDF that names no title gives its book the name of the file. Its maker reads that everywhere; everybody else reads another title, and that is the one that goes
 * out. The five ways out, as they are when the menu is open.
 */
describe("the title that is handed out is the one that others read", () => {
  const FILE = "divorce papers final";
  const ways = async (m: ReturnType<typeof open>) => {
    const { url, title } = m.sent()!;
    const shared: unknown[] = [];
    vi.stubGlobal("navigator", { share: async (what: unknown) => void shared.push(what) });
    const s = stage(SendLink, { url, title });
    (s.all("button")[0].props.onClick as () => void)();
    const [whatsapp, x, telegram, email] = s.all("a").map((a) => Object.fromEntries(new URL(a.props.href as string).searchParams));
    return { whatsapp, x, telegram, email, more: shared[0], everything: decodeURIComponent(JSON.stringify([s.all("a").map((a) => a.props), shared, m.preview()])) };
  };
  const PUBLIC_URL = `https://site.test/m/${B}/3?part=${PART}`;

  it("the maker's manga with the name of a file: Untitled book, in the preview and on each way", async () => {
    const m = await opened({ book: book({ title: FILE, can_edit: true, title_for_others: "Untitled book" }), page: 3 });
    const title = "Untitled book, page 3";
    expect(await ways(m)).toMatchObject({
      whatsapp: { text: `${title}\n${PUBLIC_URL}` },
      x: { text: title, url: PUBLIC_URL },
      telegram: { text: title, url: PUBLIC_URL },
      email: { subject: title, body: PUBLIC_URL },
      more: { title, url: PUBLIC_URL },
    });
    expect(m.preview().title).toBe("Untitled book");
    expect((await ways(m)).everything).not.toContain(FILE);
    expect(m.props(Modal)!.label).toBe(`Share ${FILE}`); // the maker's own screen says the maker's title
  });

  it("the same with a secret link", async () => {
    server.link = LINK;
    const m = await opened({ book: book({ title: FILE, can_edit: true, title_for_others: "Untitled book", visibility: "private" }) });
    const sent = await ways(m);
    expect([sent.whatsapp, sent.email.subject, m.preview().title]).toEqual([{ text: `Untitled book\nhttps://site.test/s/${LINK}?part=${PART}` }, "Untitled book", "Untitled book"]);
    expect(sent.everything).not.toContain(FILE);
  });

  it.each([{ can_edit: true, title_for_others: undefined }, { mine: true, title_for_others: undefined }, { can_edit: true, title_for_others: "" }])("whoever may edit it, and the server does not say what others read (%o): the link alone goes out", async (who) => {
    const m = await opened({ book: book({ title: FILE, mine: false, ...who }), page: 3 });
    const sent = await ways(m);
    expect([sent.whatsapp, sent.x, sent.telegram, sent.email, sent.more]).toEqual([{ text: PUBLIC_URL }, { url: PUBLIC_URL }, { url: PUBLIC_URL }, { body: PUBLIC_URL }, { url: PUBLIC_URL }]);
    expect([m.preview().title, sent.everything.includes(FILE)]).toEqual([null, false]);
  });

  it("everybody else has read the right one all along", async () => {
    const m = await opened({ book: book({ mine: false, can_edit: false }), page: 3 });
    expect([(await ways(m)).more, m.preview().title]).toEqual([{ title: "Four Tales, page 3", url: PUBLIC_URL }, "Four Tales"]);
  });
});

describe("the page behind has news while the menu is open", () => {
  const PUBLIC_WORDS = "Public: it also shows in the feed.";
  /** A promise and what ends it. */
  const later = () => {
    let come = () => {};
    server.held = new Promise((r) => (come = () => ((server.held = null), r())));
    return () => come();
  };

  it("it is private now: the normal link and the word Public are gone at once, and the server is asked", async () => {
    const m = await opened({ book: book(), page: 3 });
    expect(m.sent()!.url).toBe(`https://site.test/m/${B}/3?part=${PART}`);
    server.link = LINK;
    const come = later();
    m.live({ visibility: "private" });
    expect([m.sent(), m.words().includes(PUBLIC_WORDS), m.choices().length, server.asked]).toEqual([undefined, false, 0, [`book ${B}`]]);
    come();
    await m.settle();
    expect(m.sent()!.url).toBe(`https://site.test/s/${LINK}?part=${PART}`);
    expect(m.onChange).not.toHaveBeenCalled(); // the page knew it first
  });

  it("the switch is on its way to private: nothing is offered and nothing asked before it is answered", async () => {
    const m = await opened({ book: book({ turning: "private" }) });
    expect([m.sent(), m.words().includes(PUBLIC_WORDS), m.button("Make a secret link"), server.asked]).toEqual([undefined, false, undefined, []]);
    m.live({ visibility: "private", turning: undefined });
    await m.settle();
    expect([server.asked, !!m.button("Make a secret link"), m.words().includes(PUBLIC_WORDS)]).toEqual([[`book ${B}`], true, false]);
  });

  it("what is not true any more is not drawn once more", async () => {
    for (const news of [{ visibility: "private" }, { turning: "private" }] as const) {
      const m = await opened({ book: book() });
      const draws = m.history(SendLink).length;
      m.live(news);
      expect(m.history(SendLink).slice(draws).filter((l) => l.url.includes("/m/")), JSON.stringify(news)).toEqual([]);
    }
  });

  it("the switch is refused: it is public as before, and the server says so", async () => {
    server.book.visibility = "public";
    const m = await opened({ book: book({ turning: "private" }) });
    m.live({ turning: undefined });
    await m.settle();
    expect([server.asked, m.sent()!.url, m.words().includes(PUBLIC_WORDS)]).toEqual([[`book ${B}`], `https://site.test/m/${B}?part=${PART}`, true]);
  });

  it("the other way round, from private to public: the secret link goes, and the server is asked", async () => {
    server.link = LINK;
    const m = await opened();
    expect(m.sent()!.url).toBe(`https://site.test/s/${LINK}?part=${PART}`);
    m.live({ turning: "public" });
    expect([m.sent(), m.words().includes(PUBLIC_WORDS)]).toEqual([undefined, false]);
    server.book.visibility = "public";
    server.asked = [];
    m.live({ visibility: "public", turning: undefined });
    expect(m.sent()).toBeUndefined();
    await m.settle();
    expect([server.asked, m.sent()!.url, m.words().includes(PUBLIC_WORDS)]).toEqual([[`book ${B}`], `https://site.test/m/${B}?part=${PART}`, true]);
  });

  it("what the menu found itself and the page only repeats is not asked for again", async () => {
    server.book.visibility = "public";
    const m = await opened();
    expect([server.asked.length, m.onChange.mock.calls.length]).toEqual([1, 1]);
    m.live({ visibility: "public" });
    await m.settle();
    expect([server.asked.length, m.onChange.mock.calls.length, m.sent()!.url]).toEqual([1, 1, `https://site.test/m/${B}?part=${PART}`]);
  });

  it("an answer from before the switch comes after it: it counts no more", async () => {
    server.book.visibility = "public";
    const come = later();
    const m = open();
    m.live({ turning: "private" });
    come();
    await m.settle();
    expect([m.sent(), m.words().includes(PUBLIC_WORDS)]).toEqual([undefined, false]);
  });

  it("a manga of somebody else is private now, and the site owner still reads it: it is not theirs to share, and nobody is told that they are signed out", async () => {
    server.book.mine = false;
    const m = await opened({ book: book({ mine: false }) });
    m.live({ visibility: "private" });
    await m.settle();
    expect([m.sent(), m.alert(), m.button("Make a secret link")]).toEqual([undefined, "This manga is not here any more.", undefined]);
  });
});

describe("back in this window", () => {
  it("the link was turned off in another one: it is gone here too, and the page behind is told", async () => {
    server.link = LINK;
    const m = await opened();
    server.link = null;
    await m.comeBack();
    expect([m.sent(), !!m.button("Make a secret link"), m.told(), m.focused.at(-1), m.onChange.mock.calls.length]).toEqual([undefined, true, "The link is off.", '[data-share="make"]', 1]);
  });

  it("nothing has changed: the link stands there all the while, with its picture", async () => {
    server.link = LINK;
    const m = await opened();
    server.asked = [];
    const draws = m.history(Preview).length;
    await m.comeBack();
    expect(server.asked).toEqual([`book ${B}`]);
    expect(m.history(Preview).slice(draws).every((p) => p.src === `${API_URL}/cards/s/the-card.png?part=${PART}`)).toBe(true);
    expect([m.sent()!.url, m.onChange.mock.calls.length]).toEqual([`https://site.test/s/${LINK}?part=${PART}`, 0]);
  });

  it("nobody answers: what was read last stands", async () => {
    server.link = LINK;
    const m = await opened();
    server.next.book = [{ error: no(0) }];
    await m.comeBack();
    expect([m.sent()!.url, m.alert()]).toEqual([`https://site.test/s/${LINK}?part=${PART}`, ""]);
  });

  it("one's own public manga was made private in another one: the normal link is gone", async () => {
    const m = await opened({ book: book() });
    await m.comeBack();
    expect([server.asked, m.sent(), !!m.button("Make a secret link"), m.onChange.mock.calls.length]).toEqual([[`book ${B}`], undefined, true, 1]);
  });

  it("nobody asks about somebody else's public manga", async () => {
    const m = await opened({ book: book({ mine: false }) });
    await m.comeBack();
    expect([server.asked, !!m.sent()]).toEqual([[], true]);
  });

  it("a press since then has the last word", async () => {
    server.link = LINK;
    const m = await opened();
    let come = () => {};
    server.held = new Promise((r) => (come = r));
    [...back].forEach((run) => run());
    server.held = null;
    await m.press("Turn off this link");
    await m.press("Turn it off");
    await m.settle();
    await m.press("Make a secret link");
    await m.settle();
    expect(m.sent()!.url).toBe(`https://site.test/s/${NEW_LINK}?part=${PART}`);
    server.link = null; // what the look from before the presses has to say
    come();
    await m.settle();
    expect([m.sent()?.url, m.button("Make a secret link"), m.told()]).toEqual([`https://site.test/s/${NEW_LINK}?part=${PART}`, undefined, "The secret link is ready."]);
  });
});

it("closed while it is on its way: the page behind is told all the same", async () => {
  let answer = () => {};
  const m = await opened();
  server.held = new Promise((r) => (answer = r));
  await m.press("Make a secret link");
  m.leave();
  answer();
  await m.settle();
  expect(m.onChange).toHaveBeenCalledTimes(1);
});

// ------------------------------------------------------------------------------------------------- the link itself
describe("copying and sending", () => {
  const URL_ = "https://site.test/m/x/3";
  const wrote: string[] = [];
  let clipboard: { writeText: (t: string) => Promise<void> } | undefined;
  let share: ((what: unknown) => Promise<void>) | undefined;
  beforeEach(() => {
    wrote.length = 0;
    clipboard = { writeText: async (t) => void wrote.push(t) };
    share = undefined;
    vi.stubGlobal("navigator", { get clipboard() { return clipboard; } });
  });
  const row = (url = URL_) => {
    const did: string[] = [];
    const s = stage(SendLink, { url, title: "Four Tales" }, [], (el) => ({ focus: () => did.push("focus"), select: () => did.push("select"), scrollIntoView: () => did.push(`${el.props.role} into view`) }));
    return {
      ...s,
      did,
      copy: async () => {
        (s.props(Button)!.onClick as () => void)();
        await s.settle();
      },
      says: () => wordsOf(elementsWith(s.props(Button)!.children, "children").filter((e) => e.type === "span" && e.props.children && e.props["data-off"] === undefined).at(-1)),
      status: () => s.all("p").filter((p) => p.props.role === "status").map(wordsOf).join("").trim(),
      alert: () => s.all("p").filter((p) => p.props.role === "alert").map(wordsOf).join("").trim(),
    };
  };

  it("copies the link: Copied!, SNAP! and words for a screen reader, for a moment", async () => {
    const s = row();
    expect([s.says().trim(), s.status(), s.all(Starburst).length]).toEqual(["Copy link", "", 0]);
    await s.copy();
    expect([wrote, s.says().trim(), s.status(), s.all(Starburst).map((b) => b.props.text)]).toEqual([[URL_], "Copied!", "Link copied.", ["SNAP!"]]);
    (window as unknown as { later: (ms: number) => void }).later(2400);
    s.draw();
    expect([s.says().trim(), s.status(), s.all(Starburst).length]).toEqual(["Copy link", "", 0]);
  });

  it("copied again while it still says so: a screen reader hears it again, and the button does not flicker", async () => {
    const s = row();
    await s.copy();
    let come = () => {};
    clipboard = { writeText: () => new Promise((r) => (come = r)) };
    (s.props(Button)!.onClick as () => void)();
    s.draw();
    expect([s.says().trim(), s.status()]).toEqual(["Copied!", ""]);
    come();
    await s.settle();
    expect([s.says().trim(), s.status()]).toEqual(["Copied!", "Link copied."]);
  });

  it("refused again: it is said again, and brought into view again", async () => {
    clipboard = undefined;
    const s = row();
    const key = () => s.all("p").find((p) => p.props.role === "alert")!.key;
    await s.copy();
    const first = key();
    await s.copy();
    expect([key() === first, s.did.filter((d) => d === "alert into view").length]).toEqual([false, 2]);
  });

  it("no burst with reduced motion", async () => {
    motion.reduced = true;
    const s = row();
    await s.copy();
    expect([s.says().trim(), s.all(Starburst).length]).toEqual(["Copied!", 0]);
  });

  it.each([
    ["the browser refuses", { writeText: async () => Promise.reject(new Error("no")) }],
    ["there is no clipboard (a page without https)", undefined],
  ])("%s: the link is selected in its field, and the words say so", async (_, has) => {
    clipboard = has;
    const s = row();
    await s.copy();
    expect([s.did, s.alert(), s.says().trim(), s.status()]).toEqual([["focus", "select", "alert into view"], "Your browser did not copy the link. It is selected here, so you can copy it yourself.", "Copy link", ""]);
    const field = s.all("input")[0].props;
    // not kept by the browser either, for a reload
    expect([field.value, field.readOnly, field.autoComplete]).toEqual([URL_, true, "off"]);
  });

  it("another link was chosen meanwhile: it is not the copied one", async () => {
    const s = row();
    await s.copy();
    s.again({ url: `${URL_}0`, title: "Four Tales" });
    s.draw();
    expect(s.says().trim()).toBe("Copy link");
  });

  it("the places open in a window of their own, which learns nothing of this one", () => {
    const s = row();
    const links = s.all("a").map((a) => a.props);
    expect(links.map((a) => wordsOf(a.children).trim())).toEqual(["WhatsApp", "X", "Telegram", "Email"]);
    // a window that is opened for a mail program stays behind, empty, when no page comes into it
    expect(links.map((a) => [new URL(a.href as string).protocol, a.target])).toEqual([["https:", "_blank"], ["https:", "_blank"], ["https:", "_blank"], ["mailto:", undefined]]);
    expect(links.every((a) => a.rel === "noopener noreferrer")).toBe(true);
    expect(s.all("button")).toHaveLength(0);
  });

  it("More… only where the device has a share menu; closing that is no error", async () => {
    const asked: unknown[] = [];
    share = async (what) => {
      asked.push(what);
      throw new DOMException("closed", "AbortError");
    };
    vi.stubGlobal("navigator", { share });
    const s = row();
    const more = s.all("button")[0].props;
    expect(more["aria-label"]).toBe("More: the share menu of this device");
    (more.onClick as () => void)();
    await s.settle();
    expect([asked, s.alert()]).toEqual([[{ title: "Four Tales", url: URL_ }], ""]);
  });
});

describe("the picture", () => {
  const SRC = `https://api.test/cards/m/x/3.png?part=${PART}`;
  const show = (over: Partial<Parameters<typeof Preview>[0]> = {}) => stage(Preview, { src: SRC, title: "Four Tales", page: 3, line: "Made by @writer", ...over });
  const says = (s: ReturnType<typeof show>) => s.all("p").map(wordsOf).filter((words) => /picture/.test(words)).map((words) => words.trim());

  it("stands in its place when it is there, beside the words that a chat shows", () => {
    const s = show();
    const img = s.all("img")[0].props;
    expect([img.src, img.width, img.height, img.alt]).toEqual([SRC, 1200, 630, ""]);
    expect([s.all("figure")[0].props["aria-label"], wordsOf(s.all("figcaption")[0]).replace(/\s+/g, " ").trim(), says(s)]).toEqual(["How the link looks in a chat", "Four Tales , page 3 Made by @writer site.test", []]);
  });

  it("without a title when nobody has said which one others read: not even its page number stands there", () => {
    const words = wordsOf(show({ title: null }).all("figcaption")[0]).replace(/\s+/g, " ").trim();
    expect(words).toBe("Made by @writer site.test");
  });

  it("refused: no other picture stands there for it, for the chat gets none either, and that is said", async () => {
    const s = show();
    (s.all("img")[0].props.onError as () => void)();
    s.draw();
    await s.settle();
    expect([s.all("img").length, s.all(SvgPage).length, server.asked, says(s)]).toEqual([0, 0, [], ["The chat may show no picture now."]]);
  });

  it("the same when nobody can say which it is", async () => {
    const s = show({ src: null });
    await s.settle();
    expect([s.all("img").length, s.all(SvgPage).length, server.asked, says(s)]).toEqual([0, 0, [], ["The chat may show no picture now."]]);
  });

  it("where there is no link yet the first page of the manga stands there: of the part on the page, else of the one that the feed has", async () => {
    for (const [undrawn, art, asked] of [[[], PART, [`page ${PART} 1`]], [[PART], "e1", [`page ${PART} 1`, "page e1 1"]], [[PART, "e1"], undefined, [`page ${PART} 1`, "page e1 1"]]] as const) {
      Object.assign(server, { undrawn, asked: [] });
      const s = show({ src: null, instead: [PART, "e1"], page: 1 });
      await s.settle();
      expect([server.asked, s.props(SvgPage)?.svg, s.all("img").length, says(s)]).toEqual([asked, art && `<svg id="${art}"/>`, 0, []]);
    }
    server.undrawn = [];
    server.asked = [];
    server.next.page = [{ error: no(404) }];
    const s = show({ src: null, instead: [PART, "e1"], page: 1 });
    await s.settle();
    expect(s.props(SvgPage)?.svg).toBe('<svg id="e1"/>');
  });

  it("while nobody knows which it is, nothing else is loaded or said", () => {
    const s = show({ src: undefined });
    expect([s.all("img").length, server.asked, says(s)]).toEqual([0, [], []]);
  });
});
