import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_URL } from "./api";
import { SERVER_LIMIT_MS, linkedManga, publicManga, siteOrigin } from "./serverApi";

const B = "0123456789abcdef01234567";
const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
const INNER = "http://127.0.0.1:9";
const BOOK = { id: B, title: "Four Tales", author: "Andersen", owner_handle: "writer", mine: false, visibility: "public" };
const EDITIONS = [
  { id: "new", pages_accepted: 0 },
  { id: "shown", pages_accepted: 2 },
  { id: "old", pages_accepted: 9 },
];
const SHOWN = { id: "shown", pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "failed" }, { page_number: 3, status: "accepted" }, { page_number: 4, status: "pending" }] };

type Say = { status?: number; body?: unknown; text?: string } | Error | Promise<never>;
let says: Record<string, Say>;
let asked: [string, RequestInit][];
const paths = () => asked.map(([url]) => url.replace(INNER, ""));

beforeEach(() => {
  vi.stubEnv("API_INTERNAL_URL", INNER);
  asked = [];
  says = { [`/books/${B}`]: { body: BOOK }, [`/books/${B}/editions`]: { body: EDITIONS }, "/editions/shown": { body: SHOWN }, "/links/me": { body: { book_id: B, card: "c4rd" } } };
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    asked.push([url, init]);
    const say = says[url.replace(INNER, "")] ?? { status: 404 };
    if (say instanceof Error) return Promise.reject(say);
    // an answer that never comes ends with the signal, as fetch's does
    if (say instanceof Promise) return new Promise((_, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)));
    return Promise.resolve(new Response(say.text ?? JSON.stringify(say.body ?? { detail: "no" }), { status: say.status ?? 200 }));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const found = (page: number, part: string | null = null) => ({ book: { id: B, title: "Four Tales", author: "Andersen", maker: "writer" }, page, part });

describe("what the web server asks about a public manga", () => {
  it("the manga alone needs one question", async () => {
    expect(await publicManga(B, 1)).toEqual(found(1));
    expect(paths()).toEqual([`/books/${B}`]);
  });

  it("a page is that page when it is drawn in the edition that people see, else page 1", async () => {
    expect(await publicManga(B, 3)).toEqual(found(3));
    expect(paths().sort()).toEqual([`/books/${B}`, `/books/${B}/editions`, "/editions/shown"].sort());
    for (const page of [2, 4, 5, 99]) expect(await publicManga(B, page), String(page)).toEqual(found(1));
  });

  it("that is the edition in the feed, which the picture is of, also while a newer one is being drawn", async () => {
    says["/editions/new"] = { body: { id: "new", pages: [{ page_number: 2, status: "accepted" }] } };
    says[`/books/${B}/editions`] = { body: [{ id: "new", pages_accepted: 1 }, ...EDITIONS.slice(1)] };
    says[`/books/${B}`] = { body: { ...BOOK, feed_edition_id: "shown" } };
    expect([await publicManga(B, 3), await publicManga(B, 2)]).toEqual([found(3), found(1)]);
    // one that is not in the list, or none: the newest with a drawn page
    for (const feed_edition_id of ["gone", null]) {
      says[`/books/${B}`] = { body: { ...BOOK, feed_edition_id } };
      expect([await publicManga(B, 3), await publicManga(B, 2)], String(feed_edition_id)).toEqual([found(1), found(2)]);
    }
  });

  it("a manga without an edition opens at page 1", async () => {
    says[`/books/${B}/editions`] = { body: [] };
    expect(await publicManga(B, 3)).toEqual(found(1));
  });

  it("passes on nothing of the visitor: no cookie, no other header, no redirect, no cache", async () => {
    await publicManga(B, 3);
    expect(asked).toHaveLength(3);
    for (const [, { signal, ...init }] of asked) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(init).toEqual({ cache: "no-store", credentials: "omit", redirect: "error", headers: {} });
    }
  });

  it("a manga that this visitor may not see is gone, whichever answer says so", async () => {
    for (const path of [`/books/${B}`, `/books/${B}/editions`, "/editions/shown"]) {
      const before = says[path];
      says[path] = { status: 404 };
      expect(await publicManga(B, 3), path).toBe("gone");
      says[path] = before;
    }
  });

  it.each([
    ["503", { status: 503 }],
    ["500", { status: 500 }],
    ["a refused connection", new TypeError("fetch failed")],
    ["an answer without a book", { body: {} }],
    ["a body that is no JSON", { text: "<html>" }],
  ] as [string, Say][])("%s is a lost answer", async (_, say) => {
    says[`/books/${B}`] = say;
    expect(await publicManga(B, 1)).toBe("lost");
  });

  it("waits no longer than 2 seconds for all of it together", async () => {
    expect(SERVER_LIMIT_MS).toBe(2000);
    says["/editions/shown"] = new Promise<never>(() => {});
    const from = Date.now();
    expect(await publicManga(B, 3)).toBe("lost");
    expect(Date.now() - from).toBeLessThan(2300);
  });

  it("the setting may end with a slash; without it the public address serves when it is a full one", async () => {
    vi.stubEnv("API_INTERNAL_URL", `${INNER}//`);
    await publicManga(B, 1);
    vi.stubEnv("API_INTERNAL_URL", "");
    await publicManga(B, 1);
    expect(asked.map(([url]) => url)).toEqual([`${INNER}/books/${B}`, `${API_URL}/books/${B}`]);
  });

  it("asks nobody when the only address it knows is a path of the site", async () => {
    vi.stubEnv("API_INTERNAL_URL", "/api");
    expect(await publicManga(B, 1)).toBe("lost");
    expect(asked).toEqual([]);
  });
});

describe("the part that the address names", () => {
  const PART = "76543210fedcba9876543210";
  const drawn = (...numbers: number[]) => ({ id: PART, book_id: B, pages: [1, 2, 3, 4, 5].map((n) => ({ page_number: n, status: numbers.includes(n) ? "accepted" : "failed" })) });
  beforeEach(() => void (says[`/editions/${PART}`] = { body: drawn(1, 2, 5) }));

  it("is the one that is told, and the page is one of its own", async () => {
    expect(await publicManga(B, 1, PART)).toEqual(found(1, PART));
    expect(paths().sort()).toEqual([`/books/${B}`, `/editions/${PART}`].sort());
    expect(await publicManga(B, 2, PART)).toEqual(found(2, PART));
    expect(await publicManga(B, 5, PART)).toEqual(found(5, PART));
  });

  it("a page that it does not have is its page 1, also when the one in the feed has it", async () => {
    for (const page of [3, 4, 99]) expect(await publicManga(B, page, PART), String(page)).toEqual(found(1, PART));
    expect(await publicManga(B, 3)).toEqual(found(3));
  });

  it("another book's, one that this visitor may not read and one without its first page are as none", async () => {
    for (const [what, say] of [
      ["another book's", { body: { ...drawn(1, 2, 3, 4, 5), book_id: "f".repeat(24) } }],
      ["of no book", { body: { ...drawn(1, 2, 3, 4, 5), book_id: undefined } }],
      ["private or unknown", { status: 404 }],
      ["page 1 is not drawn", { body: drawn(2, 3) }],
      ["no page at all", { body: { ...drawn(), pages: [] } }],
    ] as [string, Say][]) {
      says[`/editions/${PART}`] = say;
      expect([await publicManga(B, 1, PART), await publicManga(B, 3, PART), await publicManga(B, 5, PART)], what).toEqual([found(1), found(3), found(1)]);
    }
  });

  it("opens no manga: one that is closed is gone, with its own part and with a part that everybody may read", async () => {
    says[`/books/${B}`] = { status: 404 };
    for (const book_id of [B, "f".repeat(24)]) {
      says[`/editions/${PART}`] = { body: { ...drawn(1, 2), book_id } };
      for (const page of [1, 2, 3]) expect(await publicManga(B, page, PART)).toBe("gone");
      expect(await linkedManga(LINK, PART)).toBe("gone");
    }
    says["/links/me"] = { status: 404 };
    asked = [];
    expect(await linkedManga(LINK, PART)).toBe("gone");
    expect(paths()).toEqual(["/links/me"]);
  });

  it("nobody can say: then nothing is said of the manga either, in the same 2 seconds", async () => {
    says[`/editions/${PART}`] = { status: 503 };
    expect(await publicManga(B, 1, PART)).toBe("lost");
    says[`/editions/${PART}`] = new Promise<never>(() => {});
    const from = Date.now();
    expect(await publicManga(B, 1, PART)).toBe("lost");
    expect(Date.now() - from).toBeLessThan(2300);
  });

  it("of a secret link is asked for with the link in the header", async () => {
    expect(await linkedManga(LINK, PART)).toMatchObject({ book: { card: "c4rd" }, page: 1, part: PART });
    expect(paths().sort()).toEqual([`/books/${B}`, `/editions/${PART}`, "/links/me"].sort());
    for (const [url, { headers }] of asked) expect([url.includes(LINK), headers]).toEqual([false, { "X-Share-Link": LINK }]);
    says[`/editions/${PART}`] = { body: { ...drawn(1), book_id: "f".repeat(24) } };
    expect(await linkedManga(LINK, PART)).toMatchObject({ page: 1, part: null });
  });
});

describe("what the web server asks about a secret link", () => {
  it("whose it is, then the book: the link in the header and in no address", async () => {
    expect(await linkedManga(LINK)).toEqual({ book: { id: B, title: "Four Tales", author: "Andersen", maker: "writer", card: "c4rd" }, page: 1, part: null });
    expect(paths()).toEqual(["/links/me", `/books/${B}`]);
    for (const [url, { signal: _, ...init }] of asked) {
      expect(url).not.toContain(LINK);
      expect(init).toEqual({ cache: "no-store", credentials: "omit", redirect: "error", headers: { "X-Share-Link": LINK } });
    }
  });
  it("one that opens nothing is gone, and one without an answer is lost", async () => {
    says["/links/me"] = { status: 404 };
    expect(await linkedManga(LINK)).toBe("gone");
    says["/links/me"] = { status: 503 };
    expect(await linkedManga(LINK)).toBe("lost");
  });
});

describe("the address of the site", () => {
  const from = (headers: Record<string, string>) => siteOrigin(new Headers(headers));
  it("is WEB_ORIGIN, whatever the request says", () => {
    vi.stubEnv("WEB_ORIGIN", "https://site.example.test/");
    expect(from({ host: "evil.example.test" })).toBe("https://site.example.test");
  });
  it("else the plain host of the request, https when the proxy says so", () => {
    for (const setting of ["", "not an address", "javascript:alert(1)"]) {
      vi.stubEnv("WEB_ORIGIN", setting);
      expect(from({ host: "localhost:3110" })).toBe("http://localhost:3110");
      expect(from({ host: "site.example.test", "x-forwarded-proto": "https" })).toBe("https://site.example.test");
      expect(from({ host: "site.example.test", "x-forwarded-proto": "https,http" })).toBe("https://site.example.test");
    }
  });
  it("and nothing for a host that is no plain name", () => {
    vi.stubEnv("WEB_ORIGIN", "");
    for (const host of ["", "a b", "a/b", "a@b", "a:x", "a:99999", "a\"b", "[::1]:80", "<b>", "a?b", "a#b", "é.test"]) {
      const headers = { get: (name: string) => (name === "host" ? host : null) };
      expect(siteOrigin(headers), host).toBeNull();
    }
    expect(from({})).toBeNull();
  });
});
