import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL, ApiError, removeBook } from "@/lib/api";
import { REMOVE_BOOK } from "@/lib/words";
import { RemoveBook, RemoveBookDialog, removeError, submitRemove } from "./RemoveBook";

const unescape = (s: string) => s.replace(/&#x27;/g, "'");
const button = (book: { can_remove?: boolean }) => unescape(renderToStaticMarkup(createElement(RemoveBook, { book: { id: "b1", ...book } })));
const dialog = (more: { closing?: boolean } = {}) =>
  unescape(renderToStaticMarkup(createElement(RemoveBookDialog, { bookId: "b1", refresh: async () => {}, onClose: () => undefined, ...more })));

const FIRST = "It leaves your shelf and the site. You can't undo this.";
const SECOND = "If MiniMax has already read this book, we keep the PDF, its text, the reading notes and the drawn pages, without your account on them. Nobody can open them on the site, not even you.";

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
  const deps = (remove: () => Promise<void>, list: () => Promise<{ id: string }[]> = async () => [{ id: "e1" }, { id: "e2" }]) => {
    const forgot: string[] = [];
    const calls: string[] = [];
    return {
      forgot,
      calls,
      deps: {
        list: async () => (calls.push("list"), list()),
        remove: async () => (calls.push("remove"), remove()),
        forget: (id: string) => void forgot.push(id),
      },
    };
  };
  it("asks for the editions before the book is gone, then forgets the reading place of each", async () => {
    const d = deps(async () => undefined);
    await submitRemove("b1", ["e2", "e9"], d.deps);
    expect(d.calls).toEqual(["list", "remove"]);
    expect(d.forgot.sort()).toEqual(["e1", "e2", "e9"]);
  });
  it("a book that is gone already (404) counts as removed", async () => {
    const d = deps(
      async () => Promise.reject(new ApiError("Book not found", 404)),
      async () => Promise.reject(new ApiError("Book not found", 404)),
    );
    await expect(submitRemove("b1", ["e9"], d.deps)).resolves.toBeUndefined();
    expect(d.forgot).toEqual(["e9"]);
  });
  it("any other answer is thrown, and nothing is forgotten", async () => {
    const d = deps(async () => Promise.reject(new ApiError("The server answered 500", 500)));
    await expect(submitRemove("b1", ["e9"], d.deps)).rejects.toMatchObject({ status: 500 });
    expect(d.forgot).toEqual([]);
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
