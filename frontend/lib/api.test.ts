import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL, ApiError, PAGES_KEPT, READ_LIMIT_MS, WRITE_LIMIT_MS, approvePlan, askSecret, closeReport, deleteAccount, generateEdition, getBook, getFeed, getMe, getPreflight, getReports, listBooks, loadPage, loadedPage, redrawPage, reportBook, resumeEdition, saveBook, setHidden, setVisibility, signInUrl, signOut, updateMe, withLink } from "@/lib/api";

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("the API client sends the session", () => {
  it("sends credentials: include on a plain read", async () => {
    const fetchMock = vi.fn(async () => answer([]));
    vi.stubGlobal("fetch", fetchMock);
    await listBooks();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.credentials).toBe("include");
  });

  it("listBooks asks for the shelf of the person by default and for the public list when told", async () => {
    const fetchMock = vi.fn(async () => answer([]));
    vi.stubGlobal("fetch", fetchMock);
    await listBooks();
    await listBooks("mine");
    await listBooks("public");
    await listBooks("saved");
    const urls = fetchMock.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(urls).toEqual([`${API_URL}/books`, `${API_URL}/books`, `${API_URL}/books?scope=public`, `${API_URL}/books?scope=saved`]);
  });

  it("setVisibility posts the choice for one book", async () => {
    const fetchMock = vi.fn(async () => answer({ id: "b1", visibility: "private" }));
    vi.stubGlobal("fetch", fetchMock);
    const book = await setVisibility("b1", "private");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API_URL}/books/b1/visibility`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ visibility: "private" });
    expect(book.visibility).toBe("private");
  });

  it("sends credentials: include on a write, and keeps its method and body", async () => {
    const fetchMock = vi.fn(async () => answer({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await signOut();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API_URL}/auth/signout`);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
  });

  it("getMe reads /auth/me and returns the answer as it is", async () => {
    const me = { user: null, signup: "open", google: true, can_make: false };
    const fetchMock = vi.fn(async () => answer(me));
    vi.stubGlobal("fetch", fetchMock);
    expect(await getMe()).toEqual(me);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(`${API_URL}/auth/me`);
  });

  it("updateMe posts only the fields given, as JSON, and returns the person", async () => {
    const user = { id: "u1", name: "Sample Reader", handle: "sample" };
    const fetchMock = vi.fn(async () => answer(user));
    vi.stubGlobal("fetch", fetchMock);
    expect(await updateMe({ welcomed: true })).toEqual(user);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API_URL}/auth/me`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ welcomed: true });
    expect(init.credentials).toBe("include");
  });
});

describe("the feed", () => {
  it("asks for the top, for a book, or for what comes after an answer", async () => {
    const fetchMock = vi.fn(async () => answer({ items: [], next_cursor: null, has_newer: false }));
    vi.stubGlobal("fetch", fetchMock);
    await getFeed();
    await getFeed({ start: "b1" });
    await getFeed({ cursor: "a+b/c=" });
    expect(fetchMock.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual([`${API_URL}/feed`, `${API_URL}/feed?start=b1`, `${API_URL}/feed?cursor=a%2Bb%2Fc%3D`]);
  });
});

describe("the pages that are kept", () => {
  it("are asked for once, and only the last ones are kept: a long feed does not fill the memory", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => (asked.push(url), answer({ page_number: 1, status: "accepted", svg: "<svg/>" })));
    for (let i = 0; i < PAGES_KEPT; i++) await loadPage(`e${i}`, 1);
    await loadPage("e0", 1); // asked for again: it is the newest one now
    expect(asked).toHaveLength(PAGES_KEPT);
    expect(loadedPage("e0", 1)?.svg).toBe("<svg/>");
    await loadPage("one more", 1);
    expect([loadedPage("e0", 1) !== null, loadedPage("e1", 1), loadedPage("e2", 1) !== null]).toEqual([true, null, true]);
    await loadPage("e1", 1);
    expect(asked).toHaveLength(PAGES_KEPT + 2);
  });
  it("a page that is not drawn is asked for again", async () => {
    vi.stubGlobal("fetch", async () => answer({ page_number: 1, status: "pending", svg: null }));
    await loadPage("waiting", 1);
    expect(loadedPage("waiting", 1)).toBeNull();
  });
});

describe("a manga that a secret link opens", () => {
  const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
  const heard = (svg = "<svg/>") => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => answer({ status: "accepted", svg }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  const linkOf = (init: RequestInit) => new Headers(init.headers).get("X-Share-Link");

  it("every read and the report send the link in the header, with the person's cookie, and no address has it", async () => {
    const fetchMock = heard();
    const read = withLink(LINK);
    await read.whose();
    await read.getBook("b1");
    await read.listEditions("b1");
    await read.getEdition("e-linked");
    await read.loadPage("e-linked", 3);
    await read.reportBook("b1", "other", "a note");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/links/me", "/books/b1", "/books/b1/editions", "/editions/e-linked", "/editions/e-linked/pages/3", "/books/b1/report"].map((p) => API_URL + p));
    for (const [url, init] of fetchMock.mock.calls) {
      expect(linkOf(init), url).toBe(LINK);
      expect(init, url).toMatchObject({ credentials: "include", cache: "no-store" });
      expect(JSON.stringify([url, init.body ?? ""])).not.toContain(LINK);
    }
    const [, report] = fetchMock.mock.calls[5];
    expect(report).toMatchObject({ method: "POST", body: JSON.stringify({ reason: "other", note: "a note" }) });
    expect(new Headers(report.headers).get("content-type")).toBe("application/json");
  });

  it("a page gets to know that there is a link, not which; the share menu alone asks for it", async () => {
    for (const [link, hasLink] of [[LINK, true], [null, false], [undefined, false]] as const) {
      vi.stubGlobal("fetch", async () => answer({ id: "b1", title: "Four Tales", link }));
      for (const found of [await getBook("b1"), await withLink("another").getBook("b1")]) expect(found).toEqual({ id: "b1", title: "Four Tales", hasLink });
      expect((await askSecret("b1")).link).toBe(link);
    }
  });

  it("a read without a link sends no such header", async () => {
    const fetchMock = heard();
    await withLink(LINK).getBook("b1");
    await getBook("b1");
    await loadPage("e-plain", 1);
    await reportBook("b1", "other", "");
    expect(fetchMock.mock.calls.map(([, init]) => linkOf(init))).toEqual([LINK, null, null, null]);
  });

  it("a page that was read with a link is not given to a view without it, nor to one with another link, nor the other way round", async () => {
    const fetchMock = heard("<svg>link</svg>");
    const other = LINK.replace("sEcret", "0ther_");
    expect((await withLink(LINK).loadPage("e-both", 1)).svg).toBe("<svg>link</svg>");
    expect(loadedPage("e-both", 1)).toBeNull();
    heard("<svg>plain</svg>");
    expect((await loadPage("e-both", 1)).svg).toBe("<svg>plain</svg>");
    heard("<svg>other</svg>");
    expect((await withLink(other).loadPage("e-both", 1)).svg).toBe("<svg>other</svg>");
    // each is kept where it belongs
    expect((await withLink(LINK).loadPage("e-both", 1)).svg).toBe("<svg>link</svg>");
    expect((await loadPage("e-both", 1)).svg).toBe("<svg>plain</svg>");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("what a refusal says holds no link", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer({ detail: "Nothing is here." }, 404)));
    const error = await withLink(LINK).whose().catch((e: ApiError) => e);
    expect(error).toMatchObject({ status: 404 });
    expect(`${(error as Error).stack}${JSON.stringify(error)}`).not.toContain(LINK);
  });
});

describe("signInUrl", () => {
  it("encodes the page to come back to", () => {
    expect(signInUrl("/books/a?x=1")).toBe(`${API_URL}/auth/google/start?next=%2Fbooks%2Fa%3Fx%3D1`);
    expect(signInUrl("/")).toBe(`${API_URL}/auth/google/start?next=%2F`);
    expect(signInUrl("/books/a?x=1").startsWith(`${API_URL}/auth/google/start?next=`)).toBe(true);
  });
});

describe("saveBook", () => {
  it.each([true, false])("tells the server what is wanted (%s) and gives what it says", async (saved) => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => answer({ saved }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(saveBook("b1", saved)).resolves.toEqual({ saved });
    expect(fetchMock.mock.calls[0][0]).toBe(`${API_URL}/books/b1/save`);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST", body: JSON.stringify({ saved }) });
  });
});

describe("reports", () => {
  it.each([
    ["a report has the reason and the words, and nothing about who sends it", () => reportBook("b1", "copyright", "It is in the shops."), "/books/b1/report", { reason: "copyright", note: "It is in the shops." }],
    ["hide", () => setHidden("b1", true), "/books/b1/hidden", { hidden: true }],
    ["show again", () => setHidden("b1", false), "/books/b1/hidden", { hidden: false }],
    ["nothing wrong: with the newest report that was read", () => closeReport("b1", "2026-12-22T10:00:00.123000+00:00"), "/reports/b1/close", { last_at: "2026-12-22T10:00:00.123000+00:00" }],
  ])("%s", async (_, send, path, body) => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => answer({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await send();
    expect(fetchMock.mock.calls).toHaveLength(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect([url, init.method, init.body && JSON.parse(String(init.body))]).toEqual([`${API_URL}${path}`, "POST", body]);
  });
  it("the site owner's list is a plain read", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => answer([]));
    vi.stubGlobal("fetch", fetchMock);
    expect(await getReports()).toEqual([]);
    expect([fetchMock.mock.calls[0][0], fetchMock.mock.calls[0][1].method]).toEqual([`${API_URL}/reports`, undefined]);
  });
});

describe("leaving takes a save that waits with it", () => {
  it.each([["signOut", () => signOut()], ["deleteAccount", () => deleteAccount("sample")]])("%s, also when its answer is lost", async (_name, leave) => {
    const data: Record<string, string> = { "ps:pending-save": "x" };
    vi.stubGlobal("sessionStorage", { removeItem: (k: string) => void delete data[k] });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("no network"))));
    await expect(leave()).rejects.toBeTruthy();
    expect(data).toEqual({});
  });
});

describe("leaving forgets the remembered view", () => {
  const memory = () => {
    const data: Record<string, string> = { "ps-view": "member" };
    return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: (k: string) => void delete data[k] };
  };

  it("signOut clears the key once the server says yes, and keeps it on a failure", async () => {
    const store = memory();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("fetch", vi.fn(async () => answer({ detail: "boom" }, 500)));
    await expect(signOut()).rejects.toBeTruthy();
    expect(store.data["ps-view"]).toBe("member");
    vi.stubGlobal("fetch", vi.fn(async () => answer({ ok: true })));
    await signOut();
    expect("ps-view" in store.data).toBe(false);
  });

  it("deleteAccount clears the key once the server says yes, and keeps it on a failure", async () => {
    const store = memory();
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("fetch", vi.fn(async () => answer({ detail: "boom" }, 500)));
    await expect(deleteAccount("sample")).rejects.toBeTruthy();
    expect(store.data["ps-view"]).toBe("member");
    vi.stubGlobal("fetch", vi.fn(async () => answer({ ok: true })));
    await deleteAccount("sample");
    expect("ps-view" in store.data).toBe(false);
  });
});

describe("no request waits for ever", () => {
  afterEach(() => vi.useRealTimers());

  const OFFLINE = "Can't reach PanelSummary. Try again in a minute.";
  const aborted = () => new DOMException("aborted", "AbortError");
  /** A server that never answers: like fetch, it gives up only when the signal says so. */
  const silent = () =>
    vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(aborted()))));
  /** Watches a promise without waiting for it: `end` stays null while it is open. */
  const watch = (p: Promise<unknown>) => {
    const seen: { end: unknown } = { end: null };
    p.then(
      (v) => (seen.end = { value: v }),
      (e) => (seen.end = e),
    );
    return seen;
  };

  it("the limits are 20 s to read and 30 s to write", () => {
    expect([READ_LIMIT_MS, WRITE_LIMIT_MS]).toEqual([20_000, 30_000]);
  });

  it.each([
    ["a GET", () => listBooks(), 20_000],
    ["a POST", () => setVisibility("b1", "private"), 30_000],
    ["a report, whose dialog stays open meanwhile", () => reportBook("b1", "other", ""), 12_000],
    ["deleting the account", () => deleteAccount("sample"), 120_000],
  ])("%s that gets no answer ends as offline at its limit, not before", async (_name, call, limit) => {
    vi.useFakeTimers();
    const fetchMock = silent();
    vi.stubGlobal("fetch", fetchMock);
    const seen = watch(call());
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(seen.end).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.end).toBeInstanceOf(ApiError);
    expect(seen.end).toMatchObject({ status: 0, message: OFFLINE });
  });

  it("an estimate that never answers ends as one that failed (null) at the limit of a read: the page then says what it knows", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", silent());
    const seen = watch(getPreflight("b1", { section_ids: ["s1"] }));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect(seen.end).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.end).toEqual({ value: null });
  });

  /** An answer whose headers came and whose body never does. */
  const halfAnswer = (status: number) =>
    vi.fn(async (_url: string, init: RequestInit) => ({
      ok: status < 400,
      status,
      json: () => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(aborted()))),
    }));

  it("the limit covers reading a good answer's body too", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", halfAnswer(200));
    const seen = watch(listBooks());
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(seen.end).toMatchObject({ status: 0, message: OFFLINE });
  });

  it.each([404, 409, 422])("a %i whose body never comes keeps its status and its sentence", async (status) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", halfAnswer(status));
    const seen = watch(setVisibility("b1", "private"));
    await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS);
    expect(seen.end).toMatchObject({ status, message: `The server answered ${status}` });
  });

  it("leaves no timer behind, after an answer, a refusal or no server", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => answer([])));
    await listBooks();
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => answer({ detail: "no" }, 409)));
    await expect(listBooks()).rejects.toMatchObject({ status: 409 });
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("down"))));
    await expect(listBooks()).rejects.toMatchObject({ status: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("who pays: the lane and the model go with a paid request, and never a key", () => {
  const own = { lane: "own_key", pair: "minimax-flash" } as const;
  const sent = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.map(([url, init]) => [String(url).slice(API_URL.length), init.body === undefined ? undefined : JSON.parse(init.body)]);

  it("with a start and with every way on; without a word about it the request is as it was", async () => {
    const fetchMock = vi.fn(async () => answer({ edition: {}, job: null }));
    vi.stubGlobal("fetch", fetchMock);
    await generateEdition("b1", { section_ids: ["s1"], ...own });
    await resumeEdition("e1", own);
    await approvePlan("e1", own);
    await redrawPage("e1", 3, own);
    await resumeEdition("e1");
    expect(sent(fetchMock)).toEqual([
      ["/books/b1/editions", { section_ids: ["s1"], ...own }],
      ["/editions/e1/resume", own],
      ["/editions/e1/approve-plan", own],
      ["/editions/e1/pages/3/redraw", own],
      ["/editions/e1/resume", undefined],
    ]);
  });

  it("the estimate of a next part says which part it comes after", async () => {
    const fetchMock = vi.fn(async () => answer({}));
    vi.stubGlobal("fetch", fetchMock);
    await getPreflight("b1", { section_ids: ["s2", "s3"] }, "e1");
    await getPreflight("b1", { pdf_page_from: 1, pdf_page_to: 4 });
    await getPreflight("b1");
    expect(sent(fetchMock).map(([url]) => url)).toEqual(["/books/b1/preflight?section_ids=s2,s3&continue_from=e1", "/books/b1/preflight?page_from=1&page_to=4", "/books/b1/preflight"]);
  });
});
