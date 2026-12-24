import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharedReader } from "@/components/reader/SharedReader";

// What the web server makes of an address that somebody shared: the tags, and what it hands to the reader. scripts/look/share-check.mjs looks at the whole answers.
const B = "0123456789abcdef01234567";
const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
const visitor = vi.hoisted(() => ({ headers: {} as Record<string, string>, cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(visitor.headers), cookies: async () => ({ get: (name: string) => (name in visitor.cookies ? { value: visitor.cookies[name] } : undefined) }) }));

let api: Record<string, unknown>;
let asked: [string, RequestInit][];
beforeEach(() => {
  vi.stubEnv("API_INTERNAL_URL", "http://inner.example.test");
  vi.stubEnv("WEB_ORIGIN", "https://site.example.test");
  Object.assign(visitor, { headers: {}, cookies: {} });
  asked = [];
  api = {
    [`/books/${B}`]: { title: "Four Tales", author: "Andersen", owner_handle: "writer" },
    [`/books/${B}/editions`]: [{ id: "e1", pages_accepted: 2 }],
    "/editions/e1": { pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "failed" }, { page_number: 3, status: "accepted" }] },
    "/links/me": { book_id: B, card: "c4rd" },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push([url, init]);
    const body = api[new URL(url).pathname];
    if (body instanceof Error) throw body;
    return body === undefined ? new Response("{}", { status: 404 }) : Response.json(body);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

type Asked = Record<string, string | string[]>;
type Props = { params: Promise<never>; searchParams: Promise<Asked> };
type Page = { default: (props: Props) => Promise<ReactElement<never>>; generateMetadata: (props: Props) => Promise<object> };
const at = async (page: Promise<unknown>, params: Record<string, string>, asked: Asked = {}) => {
  const { default: Screen, generateMetadata } = (await page) as Page;
  const props = { params: Promise.resolve(params as never), searchParams: Promise.resolve(asked) };
  const tags = await generateMetadata(props);
  return { tags, screen: (await Screen(props)) as ReactElement<{ page: number }> };
};
/** Next answers a real 404 where the page says so before anything of it was sent: the tags are the first that can. */
const missing = async (page: Promise<unknown>, params: Record<string, string>) => {
  const { default: Screen, generateMetadata } = (await page) as Page;
  const props = { params: Promise.resolve(params as never), searchParams: Promise.resolve({}) };
  for (const part of [generateMetadata, Screen]) await expect(part(props), JSON.stringify(params)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
};
const manga = (book: string, page?: string, asked?: Asked) => (page === undefined ? at(import("./m/[book]/page"), { book }, asked) : at(import("./m/[book]/[page]/page"), { book, page }, asked));
const PART = "76543210fedcba9876543210";
const NOT_ITS = "0000000000000000000000ff";
/** The part, and one of another book that everybody may read. */
const parts = () => {
  const pages = [1, 2].map((page_number) => ({ page_number, status: "accepted" }));
  Object.assign(api, { [`/editions/${PART}`]: { book_id: B, pages }, [`/editions/${NOT_ITS}`]: { book_id: "f".repeat(24), pages } });
};
/** What an address can say that is no part of this manga. */
const NONE: Asked[] = [{ part: NOT_ITS }, { part: "f".repeat(24) }, { part: "" }, { part: [PART, PART] }, { part: [PART, NOT_ITS] }, { part: PART.toUpperCase() }, { part: ` ${PART}` }, { part: "../auth/me" }, { part: "a".repeat(5000) }, { Part: PART }, { edition: PART }, { part: "\ufffd" }];

describe("/m/{book} and /m/{book}/{page}", () => {
  it("open the reader at the page, with the tags of that page", async () => {
    const { tags, screen } = await manga(B);
    expect(tags).toMatchObject({ openGraph: { title: "Four Tales", url: `https://site.example.test/m/${B}` } });
    expect(screen.type).toBe(SharedReader);
    expect(screen.props).toEqual({ bookId: B, asked: 1, page: 1, book: { title: "Four Tales", maker: "writer" }, signedIn: false });
    const third = await manga(B, "3");
    expect(third.tags).toMatchObject({ openGraph: { title: "Four Tales, page 3", url: `https://site.example.test/m/${B}/3` } });
    expect(third.screen.props).toMatchObject({ asked: 3, page: 3 });
  });

  it.each(["2", "99", "0", "abc", "-1", "1e3", "007"])("page %s is page 1, in the tags too", async (page) => {
    const { tags, screen } = await manga(B, page);
    expect(tags).toMatchObject({ openGraph: { title: "Four Tales", url: `https://site.example.test/m/${B}` } });
    expect(screen.props).toMatchObject({ asked: Number(/^[1-9]\d*$/.test(page) ? page : 1), page: 1 });
  });

  it("with a part in the address: the tags, the picture and the page are of that part", async () => {
    parts();
    const { tags, screen } = await manga(B, "2", { part: PART, utm_source: "x" });
    expect(tags).toMatchObject({ openGraph: { title: "Four Tales, page 2", url: `https://site.example.test/m/${B}/2?part=${PART}`, images: [{ url: expect.stringMatching(new RegExp(`/cards/m/${B}/2\\.png\\?part=${PART}$`)) }] } });
    expect(screen.props).toMatchObject({ asked: 2, page: 2 });
    // page 3 is one of the part in the feed, not of this one
    const third = await manga(B, "3", { part: PART });
    expect(third.tags).toMatchObject({ openGraph: { title: "Four Tales", url: `https://site.example.test/m/${B}?part=${PART}` } });
    expect(third.screen.props).toMatchObject({ asked: 3, page: 1 });
  });

  it("anything else that stands there gives the tags and the page that there are without it", async () => {
    parts();
    for (const page of [undefined, "2", "3"]) {
      const without = await manga(B, page);
      for (const asked of NONE) expect(await manga(B, page, asked), JSON.stringify(asked).slice(0, 80)).toEqual(without);
    }
  });

  it("a manga that is closed is closed with every part: the plain tags, and the reader asks", async () => {
    parts();
    delete api[`/books/${B}`];
    const without = await manga(B, "2");
    expect(without.tags).toEqual({ robots: { index: false } });
    for (const asked of [{ part: PART }, ...NONE]) expect(await manga(B, "2", asked), JSON.stringify(asked).slice(0, 80)).toEqual(without);
  });

  it("a manga that a stranger may not see gives the plain tags, also to a browser with a session: only the reader asks with it", async () => {
    visitor.cookies = { ps_session: "s3cret-cookie" };
    visitor.headers = { cookie: "ps_session=s3cret-cookie", authorization: "Bearer x", "x-forwarded-for": "192.0.2.7", referer: "https://chat.example.test/" };
    api = {};
    for (const page of [undefined, "3"]) {
      const { tags, screen } = await manga(B, page);
      expect(tags).toEqual({ robots: { index: false } });
      expect(screen.props).toEqual({ bookId: B, asked: Number(page ?? 1), page: Number(page ?? 1), book: null, signedIn: true });
    }
    expect(asked.length).toBeGreaterThan(2);
    for (const [, init] of asked) expect(init.headers).toEqual({});
  });

  it("an API that does not answer gives the site's own tags, and the reader tries by itself: a search robot must not drop a public manga for it", async () => {
    api = { [`/books/${B}`]: new TypeError("fetch failed") };
    const { tags, screen } = await manga(B, "3");
    expect(tags).toEqual({});
    expect(screen.props).toEqual({ bookId: B, asked: 3, page: 3, book: null, signedIn: false });
  });

  it("what can be no book is not here, and nobody is asked about it", async () => {
    for (const book of ["abc", "..%2Fauth%2Fme", B.toUpperCase(), `${B}0`]) await missing(import("./m/[book]/page"), { book });
    expect(asked).toEqual([]);
  });
});

describe("/s/{link}", () => {
  const linked = (link: string, asked?: Asked) => at(import("./s/[link]/page"), { link }, asked) as unknown as Promise<{ tags: object; screen: ReactElement<object> }>;

  it("opens the reader of the book that the link is of, with the picture of its card, and no robot keeps it", async () => {
    const { tags, screen } = await linked(LINK);
    expect(tags).toMatchObject({ robots: { index: false }, openGraph: { title: "Four Tales", images: [{ url: expect.stringMatching(/\/cards\/s\/c4rd\.png$/) }] } });
    expect(JSON.stringify(tags)).not.toContain(LINK);
    expect(screen.props).toEqual({ link: LINK, bookId: B, book: { title: "Four Tales", maker: "writer" }, signedIn: false });
    for (const [url, init] of asked) {
      expect(url).not.toContain(LINK);
      expect(init.headers).toEqual({ "X-Share-Link": LINK });
    }
  });

  it("with a part: its picture, and with anything else the one that there is without it. The parameter stands in the picture's address alone", async () => {
    parts();
    const without = await linked(LINK);
    const { tags, screen } = await linked(LINK, { part: PART, from: LINK });
    expect(tags).toMatchObject({ openGraph: { images: [{ url: expect.stringMatching(new RegExp(`/cards/s/c4rd\\.png\\?part=${PART}$`)) }] } });
    expect([JSON.stringify(tags).includes(LINK), screen]).toEqual([false, without.screen]);
    for (const asked of [{ part: LINK }, ...NONE]) expect(await linked(LINK, asked), JSON.stringify(asked).slice(0, 80)).toEqual(without);
    for (const [url, init] of asked) expect([url.includes(LINK), init.headers]).toEqual([false, { "X-Share-Link": LINK }]);
  });

  it("a link that opens nothing is not here", async () => {
    api["/links/me"] = undefined;
    await missing(import("./s/[link]/page"), { link: LINK });
  });

  it("nor is what can be no link, and nobody is asked about it", async () => {
    for (const link of ["short", `${LINK}.`, `${LINK}a`, "..%2Fme", LINK.replace("-", "%")]) await missing(import("./s/[link]/page"), { link });
    expect(asked).toEqual([]);
  });

  it("an API that does not answer gives the plain tags, and the reader asks whose link it is", async () => {
    api["/links/me"] = new TypeError("fetch failed");
    const { tags, screen } = await linked(LINK);
    expect(tags).toEqual({ robots: { index: false } });
    expect(screen.props).toEqual({ link: LINK, bookId: null, book: null, signedIn: false });
  });
});
