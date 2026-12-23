import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Store = typeof import("./keyStore");
const KEY = "mmfake-Q7xK2vN9bT4mW8zR1cY6hD3pL5gJ0sF7uE2aZ9kXw3";
const OTHER = "mmfake-Z1yX3wV5uT7sR9qP2oN4mL6kJ8iH0gF1eD3cB5aA7";
const PAIR = "minimax-flash" as const;
const AT = "2026-12-23T08:00:00.000Z";

/* ---- A small IndexedDB: enough for this store, with the rules that matter here ----
   One Origin is what all tabs share. Transactions on one database run one after the other, a value is copied on its way in and out, a
   transaction is complete only after its last request, and an abort takes everything back. */
type Conn = { closed: boolean; onversionchange: (() => void) | null };
type Database = { version: number; data: Map<string, unknown>; stores: Set<string>; conns: Set<Conn>; queue: Promise<void> };
class Origin {
  dbs = new Map<string, Database>();
  /** How the next openings go. */
  opening: "good" | "error" | "blocked" | "never" | "late" = "good";
  /** Makes a transaction with a write in it fail at its end, as a full disk does. */
  failCommit = false;
  durability: (string | undefined)[] = [];
  lateOpen: (() => void) | null = null;
  openConns = () => [...this.dbs.values()].reduce((n, d) => n + [...d.conns].filter((c) => !c.closed).length, 0);

  /** The `indexedDB` of one tab. */
  tab() {
    const later = (f: () => void) => void setImmediate(f);
    return {
      open: (name: string, version: number) => {
        const request: Record<string, unknown> & { result?: unknown } = {};
        const call = (handler: string) => (request[handler] as (() => void) | undefined)?.();
        const finish = () => {
          let db = this.dbs.get(name);
          const conn = this.connect(name);
          request.result = conn;
          if (!db) {
            db = { version, data: new Map(), stores: new Set(), conns: new Set(), queue: Promise.resolve() };
            this.dbs.set(name, db);
            call("onupgradeneeded");
          }
          db.conns.add(conn as unknown as Conn);
          call("onsuccess");
        };
        later(() => {
          if (this.opening === "error") call("onerror");
          else if (this.opening === "blocked") {
            this.lateOpen = finish;
            call("onblocked");
          } else if (this.opening === "late") this.lateOpen = finish;
          else if (this.opening === "good") finish();
        });
        return request;
      },
    };
  }

  /** Another tab keeps a write transaction going: all others wait until the function that this gives back is called. */
  hold() {
    let done!: () => void;
    const db = this.dbs.get("ps-own-key")!;
    db.queue = db.queue.then(() => new Promise<void>((r) => (done = r)));
    return () => done();
  }

  private connect(name: string) {
    const db = () => this.dbs.get(name)!;
    const keyOf = (key: unknown) => {
      if (!Array.isArray(key) || key.some((k) => typeof k !== "string")) throw new DOMException("not a valid key", "DataError");
      return JSON.stringify(key);
    };
    const conn = {
      closed: false,
      onversionchange: null as (() => void) | null,
      close: () => void (conn.closed = true),
      createObjectStore: (store: string) => void db().stores.add(store),
      transaction: (store: string, mode: string, options?: { durability?: string }) => {
        if (conn.closed) throw new DOMException("closed", "InvalidStateError");
        if (!db().stores.has(store)) throw new DOMException("no such store", "NotFoundError");
        this.durability.push(options?.durability);
        const tx: Record<string, unknown> = {};
        const waiting: (() => void)[] = [];
        let aborted = false;
        let over = false;
        const ask = (work: () => unknown) => {
          const request: { result?: unknown; onsuccess?: () => void } = {};
          waiting.push(() => {
            request.result = work();
            request.onsuccess?.();
          });
          return request;
        };
        const write = (work: () => void) => {
          if (mode !== "readwrite") throw new DOMException("read only", "ReadOnlyError");
          return ask(work);
        };
        tx.abort = () => {
          if (over) throw new DOMException("finished", "InvalidStateError");
          aborted = true;
        };
        tx.objectStore = () => ({
          get: (key: unknown) => {
            const k = keyOf(key);
            return ask(() => structuredClone(db().data.get(k)));
          },
          put: (value: unknown, key: unknown) => {
            const k = keyOf(key);
            const copy = structuredClone(value);
            return write(() => void db().data.set(k, copy));
          },
          clear: () => write(() => db().data.clear()),
        });
        const run = async () => {
          await new Promise((r) => setImmediate(r));
          const before = new Map(db().data);
          while (waiting.length && !aborted) {
            waiting.shift()!();
            await new Promise((r) => setImmediate(r));
          }
          over = true;
          if (aborted || (mode === "readwrite" && this.failCommit)) {
            db().data = before;
            (tx.onabort as (() => void) | undefined)?.();
          } else (tx.oncomplete as (() => void) | undefined)?.();
        };
        db().queue = db().queue.then(run);
        return tx;
      },
    };
    return conn;
  }
}

let origin: Origin;
const turns = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};
/** The module as one tab loads it. */
async function openTab(): Promise<Store> {
  vi.resetModules();
  return import("./keyStore");
}
let store: Store;
beforeEach(async () => {
  origin = new Origin();
  vi.stubGlobal("indexedDB", origin.tab());
  store = await openTab();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the key store", () => {
  it("keeps a key for one account and one pair, and gives it to nobody else", async () => {
    await store.saveKey("ann", PAIR, KEY);
    await store.saveKey("bob", PAIR, OTHER);
    expect(await store.readKey("ann", PAIR)).toBe(KEY);
    expect(await store.readKey("bob", PAIR)).toBe(OTHER);
    for (const user of ["", "an", "ann ", "Ann", "annbob", "__proto__", `ann","${PAIR}`]) expect(await store.readKey(user, PAIR), user).toBeNull();
    expect(await store.readKey("ann", "other" as typeof PAIR)).toBeNull();
    // The two parts of the name can't run into each other.
    await store.saveKey("a", "b,c" as typeof PAIR, KEY);
    expect(await store.readKey("a,b", "c" as typeof PAIR)).toBeNull();
  });

  it("gives no key when nobody is named", async () => {
    await store.saveKey("ann", PAIR, KEY);
    for (const nobody of [undefined, null, {}, ["ann"]]) await expect(store.readKey(nobody as unknown as string, PAIR)).rejects.toBeInstanceOf(store.KeyStoreError);
    await expect(store.saveKey(undefined as unknown as string, PAIR, KEY)).rejects.toBeInstanceOf(store.KeyStoreError);
  });

  it("says whether there is a key and when it was tested, without the key", async () => {
    expect(await store.keyState("ann", PAIR)).toEqual({ saved: false, tested_at: null });
    await store.saveKey("ann", PAIR, KEY);
    expect(await store.keyState("ann", PAIR)).toEqual({ saved: true, tested_at: null });
    await store.markTested("ann", PAIR, AT);
    expect(await store.keyState("ann", PAIR)).toEqual({ saved: true, tested_at: AT });
    expect(await store.keyState("bob", PAIR)).toEqual({ saved: false, tested_at: null });
    expect(await store.readKey("ann", PAIR)).toBe(KEY);
    await store.saveKey("ann", PAIR, OTHER); // another key has not been tested
    expect(await store.keyState("ann", PAIR)).toEqual({ saved: true, tested_at: null });
  });

  it("marks no test for a key that is not there", async () => {
    await store.markTested("ann", PAIR, AT);
    expect(await store.keyState("ann", PAIR)).toEqual({ saved: false, tested_at: null });
    expect(origin.dbs.get("ps-own-key")!.data.size).toBe(0);
  });

  it("removeKeys takes the keys of every account away", async () => {
    await store.saveKey("ann", PAIR, KEY);
    await store.saveKey("bob", PAIR, OTHER);
    await store.removeKeys();
    expect(await store.readKey("ann", PAIR)).toBeNull();
    expect(await store.keyState("bob", PAIR)).toEqual({ saved: false, tested_at: null });
    expect([...origin.dbs.keys()]).toEqual(["ps-own-key"]);
    expect(origin.dbs.get("ps-own-key")!.data.size).toBe(0);
    await store.removeKeys(); // with nothing in it
  });

  it("removeKeys says so only when it is true: a removal that did not go through is an error", async () => {
    await store.saveKey("ann", PAIR, KEY);
    origin.failCommit = true;
    await expect(store.removeKeys()).rejects.toBeInstanceOf(store.KeyStoreError);
    origin.failCommit = false;
    expect(await store.readKey("ann", PAIR)).toBe(KEY);
    origin.durability = [];
    await store.removeKeys();
    expect(origin.durability).toEqual(["strict"]); // on the disk, not only on its way there
  });

  it("saveKey and markTested report a write that did not go through", async () => {
    origin.failCommit = true;
    await expect(store.saveKey("ann", PAIR, KEY)).rejects.toBeInstanceOf(store.KeyStoreError);
    origin.failCommit = false;
    expect(await store.readKey("ann", PAIR)).toBeNull();
    await store.saveKey("ann", PAIR, KEY);
    origin.failCommit = true;
    await expect(store.markTested("ann", PAIR, AT)).rejects.toBeInstanceOf(store.KeyStoreError);
  });
});

describe("two tabs", () => {
  it("a removal in one works while another holds the database open, and the other gets no key any more", async () => {
    const other = await openTab();
    await store.saveKey("ann", PAIR, KEY);
    expect(await other.readKey("ann", PAIR)).toBe(KEY);
    // A tab with other code, that opened the database and never lets go of it.
    const holder: { result?: { closed: boolean }; onsuccess?: () => void } = origin.tab().open("ps-own-key", 1);
    await new Promise<void>((r) => (holder.onsuccess = r));
    expect(origin.openConns()).toBe(1);
    await store.removeKeys();
    expect(holder.result!.closed).toBe(false);
    expect(await other.readKey("ann", PAIR)).toBeNull();
    expect(await other.keyState("ann", PAIR)).toEqual({ saved: false, tested_at: null });
  });

  it("a test that ends after a removal does not bring the key back", async () => {
    const other = await openTab();
    await store.saveKey("ann", PAIR, KEY);
    await Promise.all([store.removeKeys(), other.markTested("ann", PAIR, AT), other.keyState("ann", PAIR)]);
    expect(await other.readKey("ann", PAIR)).toBeNull();
    expect(origin.dbs.get("ps-own-key")!.data.size).toBe(0);
  });

  it("a write in another tab that does not end: an error after 5 seconds, and what was asked does not happen later", async () => {
    await store.saveKey("ann", PAIR, KEY);
    const letGo = origin.hold();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ends: string[] = [];
    const all = [store.removeKeys(), store.saveKey("bob", PAIR, OTHER), store.readKey("ann", PAIR)].map((p) => p.then(() => ends.push("done"), (e: Error) => ends.push(e.name)));
    await turns();
    vi.advanceTimersByTime(4999);
    await turns();
    expect(ends).toEqual([]);
    vi.advanceTimersByTime(1);
    await Promise.all(all);
    expect(ends).toEqual(["KeyStoreError", "KeyStoreError", "KeyStoreError"]);
    expect(origin.openConns()).toBe(0);
    letGo();
    vi.useRealTimers();
    await turns();
    expect(await store.readKey("ann", PAIR)).toBe(KEY); // not removed behind the back of a page that was told it failed
    expect(await store.readKey("bob", PAIR)).toBeNull();
  });

  it("holds no connection between two uses, also after a failure", async () => {
    await store.saveKey("ann", PAIR, KEY);
    expect(await store.readKey("ann", PAIR)).toBe(KEY);
    await store.removeKeys();
    origin.failCommit = true;
    await store.removeKeys().catch(() => {});
    expect(origin.openConns()).toBe(0);
  });
});

describe("a browser that can't keep a key", () => {
  const every = (s: Store): [string, () => Promise<unknown>][] => [
    ["saveKey", () => s.saveKey("ann", PAIR, KEY)],
    ["readKey", () => s.readKey("ann", PAIR)],
    ["removeKeys", () => s.removeKeys()],
    ["keyState", () => s.keyState("ann", PAIR)],
    ["markTested", () => s.markTested("ann", PAIR, AT)],
  ];
  const allFail = async () => {
    for (const [name, run] of every(store)) {
      const error = await run().then(() => null, (e: unknown) => e as Error);
      expect(error, name).toBeInstanceOf(store.KeyStoreError);
      expect([error!.name, error!.message, error!.cause], name).toEqual(["KeyStoreError", "This browser can't keep a key.", undefined]);
      expect(JSON.stringify(Object.getOwnPropertyNames(error).map((k) => String((error as unknown as Record<string, unknown>)[k]))), name).not.toContain(KEY.slice(-8));
    }
  };

  it("has no IndexedDB", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await allFail();
  });
  it("throws when the page asks for IndexedDB", async () => {
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, get: () => { throw new DOMException(`denied ${KEY}`, "SecurityError"); } });
    await allFail();
    Reflect.deleteProperty(globalThis, "indexedDB");
  });
  it("throws when the database is opened, as some private windows do", async () => {
    vi.stubGlobal("indexedDB", { open: () => { throw new DOMException("private", "InvalidStateError"); } });
    await allFail();
  });
  it("fails to open the database", async () => {
    origin.opening = "error";
    await allFail();
  });
  it("has the database blocked, and a late opening is closed again", async () => {
    origin.opening = "blocked";
    await allFail();
    origin.lateOpen!();
    expect(origin.openConns()).toBe(0);
  });
  it("never answers: an error after 5 seconds, and a late opening saves nothing", async () => {
    origin.opening = "late";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let error: unknown = null;
    const saving = store.saveKey("ann", PAIR, KEY).catch((e: unknown) => (error = e));
    await new Promise((r) => setImmediate(r));
    vi.advanceTimersByTime(4999);
    await new Promise((r) => setImmediate(r));
    expect(error).toBeNull();
    vi.advanceTimersByTime(1);
    await saving;
    expect(error).toBeInstanceOf(store.KeyStoreError);
    origin.lateOpen!();
    expect(origin.openConns()).toBe(0);
    origin.opening = "good";
    expect(await store.readKey("ann", PAIR)).toBeNull();
  });
});
