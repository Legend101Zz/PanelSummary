// A guest pressed Save and goes on to Google. What they wanted to save waits here until they are back: one book id and the time, in this tab's
// session storage, for as long as the server lets a sign-in take. It is for that one return and nothing else: SignInProvider drops it in every
// other case, and the Save button of that book takes it.

export const PENDING_SAVE_KEY = "ps:pending-save";
/** The same ten minutes as the sign-in itself (FLOW_SECONDS, backend/app/api/auth.py). */
export const PENDING_SAVE_MS = 10 * 60 * 1000;

export function leaveSave(bookId: string, now: number): void {
  try {
    sessionStorage.setItem(PENDING_SAVE_KEY, JSON.stringify({ book: bookId, at: now }));
  } catch {
    /* the browser keeps nothing: the person signs in, and presses Save again */
  }
}

export function dropSave(): void {
  try {
    sessionStorage.removeItem(PENDING_SAVE_KEY);
  } catch {
    /* then there is nothing */
  }
}

/** The book that waits, without taking it. */
export function leftSave(now: number): string | null {
  try {
    const { book, at } = JSON.parse(sessionStorage.getItem(PENDING_SAVE_KEY)!);
    return typeof book === "string" && book && typeof at === "number" && at <= now && now - at <= PENDING_SAVE_MS ? book : null;
  } catch {
    return null; // nothing there, damaged, or no storage
  }
}

/** The book that waits, once: it is gone after this, also when it was too old. */
export function takeSave(now: number): string | null {
  const book = leftSave(now);
  dropSave();
  return book;
}
