import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui";
import { API_URL, ApiError, removeBook } from "@/lib/api";
import { emptyPage, stage } from "@/lib/testing/stage";
import { REMOVE_BOOK } from "@/lib/words";
import { NotSent, NotYou, RemoveBook, RemoveBookDialog, removeError, submitRemove, whoHasIt, type Person } from "./RemoveBook";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("react-dom", async (original) => ({ ...(await original<object>()), createPortal: (node: unknown) => node }));

const unescape = (s: string) => s.replace(/&#x27;/g, "'");
const button = (book: { can_remove?: boolean }) => unescape(renderToStaticMarkup(createElement(RemoveBook, { book: { id: "b1", ...book } })));
const dialog = (more: { closing?: boolean; pagesAtWork?: boolean } = {}) =>
  unescape(renderToStaticMarkup(createElement(RemoveBookDialog, { bookId: "b1", person: { id: "u1", handle: "sample" }, editions: new Set<string>(), refresh: async () => {}, onClose: () => undefined, ...more })));

const FIRST = "It leaves your shelf and the site. You can't undo this.";
const SECOND = "If you pressed Generate for this book, MiniMax, the AI service that reads it, may have read it and made reading notes. If there are reading notes, we keep them with the PDF, its text, the plans and the drawn pages, without your account on them. Nobody can open them on the site, not even you.";

describe("RemoveBook: who sees the button", () => {
  it("the person who has the book sees one quiet button with the bin", () => {
    const h = button({ can_remove: true });
    expect(h.match(/<button/g)).toHaveLength(1);
    expect(h).toMatch(/<button[^>]*class="[^"]*quiet[^"]*"[^>]*><svg[\s\S]*<span>Remove this book…<\/span><\/button>/);
    expect(h).not.toContain('role="dialog"'); // nothing is asked until it is pressed
  });
  it("there is no button when the server does not say the book can be removed (someone else's, the installed sample)", () => {
    expect(button({ can_remove: false })).toBe("");
    expect(button({})).toBe("");
  });
});

describe("RemoveBookDialog", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("asks the question and says, letter for letter, what goes and what stays", () => {
    const h = dialog();
    expect(h).toMatch(/role="dialog"/);
    expect(h).toContain('aria-label="Remove this book?"');
    expect(h).toMatch(/<h2[^>]*>Remove this book\?<\/h2>/);
    expect(REMOVE_BOOK.body).toEqual([FIRST, SECOND]);
    expect(h).toContain(`<p>${FIRST}</p>`);
    expect(h).toContain(SECOND);
  });
  it("is described by both paragraphs, and only the second is set apart in a note", () => {
    const h = dialog();
    const id = h.match(/<section[^>]*aria-describedby="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    const from = h.indexOf(`<div id="${id}"`);
    const described = h.slice(from, h.indexOf("<button", from));
    expect(described).toContain(FIRST);
    expect(described).toContain(SECOND);
    const note = h.match(/<div class="[^"]*_note_[^"]*"[^>]*>[\s\S]*?<\/div><\/div><\/div>/)?.[0] ?? "";
    expect(note).toContain(SECOND);
    expect(note).not.toContain(FIRST);
  });
  it("says that the pages at work count, only for a book that is being drawn with free pages", () => {
    expect(dialog()).not.toContain("still count");
    expect(dialog({ pagesAtWork: true })).toContain(`<p>${FIRST} The pages that are being drawn right now still count as free pages you used.</p>`);
  });
  it("keeps the words it opened with: a page that is done meanwhile changes none of them, the next opening does", () => {
    vi.stubGlobal("document", emptyPage().document);
    const props = { book: { id: "b1", can_remove: true }, pagesAtWork: true };
    const s = stage(RemoveBook, props);
    const press = () => void (s.props(Button)!.onClick as unknown as (e: object) => void)({ currentTarget: null });
    press();
    s.again(props);
    expect(s.props(RemoveBookDialog)!.pagesAtWork).toBe(true);
    s.again({ ...props, pagesAtWork: false });
    expect(s.props(RemoveBookDialog)!.pagesAtWork).toBe(true);
    press();
    s.draw();
    expect(s.props(RemoveBookDialog)!.pagesAtWork).toBe(false);
  });
  it("is one press: no field, Cancel and Remove it, neither off, nothing orange", () => {
    const h = dialog();
    expect(h).not.toContain("<input");
    expect(h).toMatch(/<span>Cancel<\/span>/);
    expect(h).toMatch(/<span>Remove it<\/span>/);
    expect(h).not.toContain('aria-disabled="true"');
    expect(h).not.toMatch(/<button[^>]*primary/);
  });
  it("takes no input while it is leaving", () => {
    expect(dialog({ closing: true })).toMatch(/<section[^>]*data-closing=""[^>]*inert=""/);
  });
});

describe("removeError", () => {
  it("does not say it failed when the book may be gone", () => {
    for (const e of [new ApiError("Can't reach PanelSummary. Try again in a minute.", 0), new ApiError("The server answered 500", 500), new ApiError("The server answered 502", 502), new ApiError("Sign in first.", 401), new SyntaxError("Unexpected token <"), "nope"]) {
      expect(removeError(e), String(e)).toBe("We could not tell whether the book was removed. Load this page again to see.");
    }
  });
  it("shows the server's own sentence for a 409, and one plain sentence for anything else", () => {
    expect(removeError(new ApiError("The sample book can't be removed.", 409))).toBe("The sample book can't be removed.");
    for (const e of [new ApiError("The server answered 409", 409), new ApiError("Only the person who made this manga can remove it.", 403), new ApiError("Too many requests", 429)]) {
      expect(removeError(e)).toBe("Removing did not work. Try again.");
    }
  });
});

describe("submitRemove", () => {
  type Who = () => Promise<{ id: string; handle: string } | null>;
  const SAMPLE = { id: "u1", handle: "sample" };
  const WRITER = { id: "u2", handle: "writer" };
  /** Who the page's book was given to: known since the page opened, or not known (GET /auth/me had failed). */
  const known = (): Person => ({ id: "u1", handle: "sample" });
  const unknown = (): Person => ({ id: null, handle: "sample" });
  const gone = async () => Promise.reject(new ApiError("Book not found", 404));
  const deps = (remove: () => Promise<void>, list: () => Promise<{ id: string }[]> = async () => [{ id: "e1" }, { id: "e2" }], signedIn: Who = async () => SAMPLE) => {
    const forgot: string[] = [];
    const calls: string[] = [];
    return {
      forgot,
      calls,
      deps: {
        list: async () => (calls.push("list"), list()),
        remove: async () => (calls.push("remove"), remove()),
        forget: (id: string) => void forgot.push(id),
        signedIn: async () => (calls.push("who"), signedIn()),
      },
    };
  };
  const editions = (...ids: string[]) => new Set(ids);

  it("asks for the editions before the book is gone, then forgets the reading place of each", async () => {
    const d = deps(async () => undefined);
    await submitRemove("b1", editions("e2", "e9"), known(), d.deps);
    expect(d.calls).toEqual(["list", "remove"]);
    expect(d.forgot.sort()).toEqual(["e1", "e2", "e9"]);
  });
  it("a 404 counts as removed only when the person who opened the dialog is still signed in", async () => {
    const d = deps(gone, gone);
    await expect(submitRemove("b1", editions("e9"), known(), d.deps)).resolves.toBeUndefined();
    expect(d.calls).toEqual(["list", "remove", "who"]);
    expect(d.forgot).toEqual(["e9"]);
  });
  it("signed out, or another account: a 401, a 403 or a 404 removes nothing and forgets nothing", async () => {
    for (const status of [401, 403, 404]) {
      for (const now of [null, WRITER]) {
        const d = deps(async () => Promise.reject(new ApiError("no", status)), undefined, async () => now);
        await expect(submitRemove("b1", editions("e9"), known(), d.deps), `${status} ${now}`).rejects.toBeInstanceOf(NotYou);
        expect(d.forgot).toEqual([]);
      }
    }
    // the same person refused with a 401 or a 403: the book was not said to be gone
    for (const status of [401, 403]) {
      const same = deps(async () => Promise.reject(new ApiError("no", status)));
      await expect(submitRemove("b1", editions("e9"), known(), same.deps)).rejects.toBeInstanceOf(NotYou);
      expect(same.forgot).toEqual([]);
    }
  });
  it("when nobody answers who is signed in, we cannot tell", async () => {
    for (const failure of [new ApiError("The server answered 429", 429), new ApiError("Can't reach PanelSummary.", 0), new SyntaxError("<")]) {
      const d = deps(gone, undefined, async () => Promise.reject(failure));
      const error = await submitRemove("b1", editions("e9"), known(), d.deps).catch((e) => e);
      expect(removeError(error), String(failure)).toBe("We could not tell whether the book was removed. Load this page again to see.");
      expect(d.forgot).toEqual([]);
    }
  });
  it("any other answer is thrown, nobody is asked about, and nothing is forgotten", async () => {
    const d = deps(async () => Promise.reject(new ApiError("The server answered 500", 500)));
    await expect(submitRemove("b1", editions("e9"), known(), d.deps)).rejects.toMatchObject({ status: 500 });
    expect(d.calls).toEqual(["list", "remove"]);
    expect(d.forgot).toEqual([]);
  });
  describe("when nobody knew who was signed in as the page opened, that is asked first", () => {
    it("the person who has the book: then the request goes out, and the page knows them from now on", async () => {
      const person = unknown();
      const d = deps(async () => undefined);
      await submitRemove("b1", editions(), person, d.deps);
      expect(d.calls).toEqual(["who", "list", "remove"]);
      expect(person.id).toBe("u1");
    });
    it("nobody, or another account: nothing is sent, and the page still knows nobody", async () => {
      for (const now of [null, WRITER]) {
        const person = unknown();
        const d = deps(async () => undefined, undefined, async () => now);
        await expect(submitRemove("b1", editions("e9"), person, d.deps)).rejects.toBeInstanceOf(NotYou);
        expect(d.calls).toEqual(["who"]);
        expect(d.forgot).toEqual([]);
        expect(person.id).toBeNull();
      }
    });
    it("no answer: nothing is sent, so the book is still there", async () => {
      const d = deps(async () => undefined, undefined, async () => Promise.reject(new ApiError("Can't reach PanelSummary.", 0)));
      const error = await submitRemove("b1", editions("e9"), unknown(), d.deps).catch((e) => e);
      expect(error).toBeInstanceOf(NotSent);
      expect(removeError(error)).toBe("Removing did not work. Try again.");
      expect(d.calls).toEqual(["who"]);
    });
    it("a book with no owner to name (from before accounts): whoever is signed in", async () => {
      const person: Person = { id: null, handle: null };
      const d = deps(async () => undefined, undefined, async () => WRITER);
      await submitRemove("b1", editions(), person, d.deps);
      expect(person.id).toBe("u2");
    });
  });
  it("another account signed in after the page opened: every press says so, however often the dialog is opened", async () => {
    const person = known();
    const d = deps(gone, gone, async () => WRITER);
    for (let press = 0; press < 3; press++) await expect(submitRemove("b1", editions("e9"), person, d.deps)).rejects.toBeInstanceOf(NotYou);
    expect(person.id).toBe("u1");
    expect(d.forgot).toEqual([]);
  });
  it("a second press after a lost answer forgets the reading places the first press listed", async () => {
    const kept = editions("e9");
    const lost = deps(async () => Promise.reject(new ApiError("The server answered 504", 504)));
    await expect(submitRemove("b1", kept, known(), lost.deps)).rejects.toMatchObject({ status: 504 });
    const second = deps(gone, gone);
    await submitRemove("b1", kept, known(), second.deps);
    expect(second.forgot.sort()).toEqual(["e1", "e2", "e9"]);
  });
});

describe("whoHasIt: who the page's book was given to", () => {
  it("the signed-in person, when the book is theirs", () => {
    expect(whoHasIt("sample", { id: "u1", handle: "sample" })).toEqual({ id: "u1", handle: "sample" });
    expect(whoHasIt(null, { id: "u1", handle: "sample" })).toEqual({ id: "u1", handle: null });
  });
  it("nobody is known: not asked yet, no answer, or the book says it is someone else's", () => {
    for (const user of [null, { id: "u2", handle: "writer" }]) expect(whoHasIt("sample", user)).toEqual({ id: null, handle: "sample" });
  });
});

describe("removeError: not the person who opened the dialog", () => {
  it("says so, letter for letter", () => {
    expect(removeError(new NotYou())).toBe("You are signed out, or signed in with another account. Sign in again and look at your shelf.");
  });
});

describe("removeBook", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("posts to the book's remove route with the session", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(removeBook("b1")).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API_URL}/books/b1/remove`);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
  });
});
