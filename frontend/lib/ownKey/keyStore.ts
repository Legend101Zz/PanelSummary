/** Keeps a person's own model key in this browser (IndexedDB), for one account and one pair. Nothing here sends anything anywhere. */
import type { PairId } from "./pairs";

const DATABASE = "ps-own-key";
const STORE = "keys";
const WITHIN = 5000; // milliseconds: a browser that never answers, or another tab that keeps writing, must not hold up a sign-out

interface Saved {
  key: string;
  tested_at: string | null;
}

/** The store can't be used, or did not do what was asked. It never says why: the browser's own error stays out of it. */
export class KeyStoreError extends Error {
  constructor() {
    super("This browser can't keep a key.");
    this.name = "KeyStoreError";
  }
}

function open(limit: AbortSignal): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    limit.addEventListener("abort", reject);
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onupgradeneeded = () => void request.result.createObjectStore(STORE);
    request.onerror = reject;
    request.onblocked = () => {
      blocked = true;
      reject();
    };
    request.onsuccess = () => {
      if (blocked || limit.aborted) request.result.close(); // too late: nobody waits for it any more
      else resolve(request.result);
    };
  });
}

/**
 * One transaction on a connection of its own, so that no tab holds the database open. It is done only when the browser says that all of it
 * is. When the time is up it is taken back, so that nothing happens later that a page was told has failed.
 */
async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), WITHIN);
  let database: IDBDatabase | undefined;
  try {
    const db = (database = await open(limit.signal));
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode, { durability: "strict" });
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = reject;
      limit.signal.addEventListener("abort", () => {
        reject();
        try {
          transaction.abort();
        } catch {} // it is just being finished
      });
    });
  } catch {
    throw new KeyStoreError();
  } finally {
    clearTimeout(timer);
    database?.close();
  }
}

const find = (userId: string, pair: PairId) => transact<Saved | undefined>("readonly", (store) => store.get([userId, pair]));

/** Saves a key for this account, in the place of an earlier one. A new key counts as not tested. */
export async function saveKey(userId: string, pair: PairId, key: string): Promise<void> {
  await transact("readwrite", (store) => store.put({ key, tested_at: null } satisfies Saved, [userId, pair]));
}

/** The key that this account saved in this browser, or null. */
export async function readKey(userId: string, pair: PairId): Promise<string | null> {
  return (await find(userId, pair))?.key ?? null;
}

/**
 * Removes the keys of every account. When it resolves, no page of this site can read them any more, in no open tab; it throws when that is not
 * sure. The browser may keep the old bytes in files of its own for a while: to end a key for certain, delete it at the provider.
 */
export async function removeKeys(): Promise<void> {
  await transact("readwrite", (store) => store.clear());
}

/** What a page may show about a key. The key itself is not in it. */
export async function keyState(userId: string, pair: PairId): Promise<{ saved: boolean; tested_at: string | null }> {
  const saved = await find(userId, pair);
  return { saved: !!saved, tested_at: saved?.tested_at ?? null };
}

/** Notes when the saved key was last seen to work (an ISO time). A key that was removed meanwhile does not come back. */
export async function markTested(userId: string, pair: PairId, at: string): Promise<void> {
  await transact("readwrite", (store) => {
    const request: IDBRequest<Saved | undefined> = store.get([userId, pair]);
    request.onsuccess = () => {
      if (request.result) store.put({ ...request.result, tested_at: at }, [userId, pair]);
    };
    return request;
  });
}
