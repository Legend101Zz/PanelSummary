import { ApiError, getBook, saveBook } from "@/lib/api";

/** How it ended. `refused`: the server said no, or it says that nothing changed. `signedOut`: it says that nobody is signed in. `unclear`: nobody could say. */
export type SaveEnd = "saved" | "removed" | "refused" | "signedOut" | "unclear";
type Tell = (saved: boolean, end: SaveEnd) => void;

/** The books that are being asked about, each with what the last press wants. Kept here and not with the button: a card leaves the feed and comes back while its request is out. */
const out = new Map<string, { wanted: boolean; tell: Tell }>();

/**
 * Tells the server what the last press wants. One request at a time for a book, so the last press is also the last thing the server hears. `tell`
 * gets what the book is in the end, once. After an answer that was lost the server is asked what it has.
 */
export async function sendSave(bookId: string, wanted: boolean, tell: Tell): Promise<void> {
  const waits = out.get(bookId);
  if (waits) return void Object.assign(waits, { wanted, tell });
  const press = { wanted, tell };
  out.set(bookId, press);
  // what the server has; null when nobody knows. The button showed it, and the press asks for the other
  let has: boolean | null = !wanted;
  let end: SaveEnd | null = null;
  while (press.wanted !== has && !end) {
    const asked: boolean = press.wanted;
    let status = 0;
    try {
      has = (await saveBook(bookId, asked)).saved;
    } catch (e) {
      if (e instanceof ApiError) status = e.status;
      if (status < 400 || status >= 500) has = await getBook(bookId).then((book) => book.saved === true, () => null);
    }
    if (press.wanted === asked && has !== asked) end = has === null ? "unclear" : status === 401 ? "signedOut" : "refused";
  }
  out.delete(bookId);
  const saved = has ?? !press.wanted;
  press.tell(saved, end ?? (saved ? "saved" : "removed"));
}

/** A button that comes to the page while its book is still being asked about: it gets what the last press wants, and hears how that ends. Else null. */
export function joinSave(bookId: string, tell: Tell): boolean | null {
  const press = out.get(bookId);
  if (!press) return null;
  press.tell = tell;
  return press.wanted;
}

/** What the last press wants of every book that is being asked about. `keep` hears how each ends, unless its button comes to the page before (joinSave). */
export const savesOut = (keep: (bookId: string, saved: boolean) => void): Record<string, boolean> =>
  Object.fromEntries([...out.keys()].map((id) => [id, joinSave(id, (saved) => keep(id, saved))!]));
