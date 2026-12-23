import { ApiError, getBook, saveBook } from "@/lib/api";

/** How it ended. `refused`: the server said no, or it says that nothing changed. `unclear`: nobody could say. */
export type SaveEnd = "saved" | "removed" | "refused" | "unclear";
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
    try {
      has = (await saveBook(bookId, asked)).saved;
    } catch (e) {
      const saidNo = e instanceof ApiError && e.status >= 400 && e.status < 500;
      if (!saidNo) has = await getBook(bookId).then((book) => book.saved === true, () => null);
      if (press.wanted === asked && has !== asked) end = has === null ? "unclear" : "refused";
    }
  }
  out.delete(bookId);
  const saved = has ?? !press.wanted;
  press.tell(saved, end ?? (saved ? "saved" : "removed"));
}
