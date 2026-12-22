import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL, deleteAccount, getMe, listBooks, setVisibility, signInUrl, signOut, updateMe } from "@/lib/api";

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
    const urls = fetchMock.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(urls).toEqual([`${API_URL}/books`, `${API_URL}/books`, `${API_URL}/books?scope=public`]);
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

describe("signInUrl", () => {
  it("encodes the page to come back to", () => {
    expect(signInUrl("/books/a?x=1")).toBe(`${API_URL}/auth/google/start?next=%2Fbooks%2Fa%3Fx%3D1`);
    expect(signInUrl("/")).toBe(`${API_URL}/auth/google/start?next=%2F`);
    expect(signInUrl("/books/a?x=1").startsWith(`${API_URL}/auth/google/start?next=`)).toBe(true);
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
