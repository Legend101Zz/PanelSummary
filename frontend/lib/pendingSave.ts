// A guest pressed Save and goes on to Google. What they wanted to save waits here until they are back: one book id, the time and the mark of this
// sign-in, in this tab's session storage, for as long as the server lets a sign-in take. It counts only on that one return, whose address has the same
// mark: a page that is opened in any other way can belong to somebody who signed in elsewhere. SignInProvider drops it in every other case, and the
// Save button of that book takes it.

export const PENDING_SAVE_KEY = "ps:pending-save";
/** The same ten minutes as the sign-in itself (FLOW_SECONDS, backend/app/api/auth.py). */
export const PENDING_SAVE_MS = 10 * 60 * 1000;

/** In the address that the server sends the person back to, and there as long as the save waits, so that a reload does not lose it. */
const MARK = /^back=save[0-9a-z]{8}$/;
const markIn = (href: string) => (href.split("?", 2)[1] ?? "").split("&").find((piece) => MARK.test(piece)) ?? null;
/** For one sign-in, so that an older address, or one that somebody else copied, is not taken for its return. */
export const newMark = () => `back=save${Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => (n % 36).toString(36)).join("")}`;
const here = () => (typeof window === "undefined" ? "" : (window.location?.search ?? ""));

/** A path-and-query (or a query alone) without a mark. Everything else stays as it is written. */
export function withoutMark(href: string): string {
  if (!markIn(href)) return href;
  const query = href.indexOf("?");
  const rest = href.slice(query + 1).split("&").filter((piece) => !MARK.test(piece));
  return href.slice(0, query) + (rest.length ? `?${rest.join("&")}` : "");
}
/** The page to come back to, for the sign-in that began with Save. */
export const backToSave = (next: string, mark: string): string => {
  const plain = withoutMark(next);
  return `${plain}${plain.includes("?") ? "&" : "?"}${mark}`;
};
/** An address that a page gives itself while the save may still wait: with the mark when it is there now. */
export function keepMark(href: string): string {
  const mark = markIn(here());
  return mark ? backToSave(href, mark) : href;
}

export function leaveSave(bookId: string, mark: string, now: number): void {
  try {
    sessionStorage.setItem(PENDING_SAVE_KEY, JSON.stringify({ book: bookId, at: now, mark }));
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
  if (!markIn(here())) return;
  // after Next has begun, with no state of ours: SignInNotice says why
  window.setTimeout(() => {
    const { pathname, search, hash } = window.location;
    if (markIn(search)) window.history.replaceState(null, "", `${pathname}${withoutMark(search)}${hash}`);
  }, 0);
}

/** The book that waits for this return, without taking it. */
export function leftSave(now: number): string | null {
  const returned = markIn(here());
  if (!returned) return null;
  try {
    const { book, at, mark } = JSON.parse(sessionStorage.getItem(PENDING_SAVE_KEY)!);
    return mark === returned && typeof book === "string" && book && typeof at === "number" && at <= now && now - at <= PENDING_SAVE_MS ? book : null;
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
