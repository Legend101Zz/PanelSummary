// A guest pressed Save and goes on to Google. What they wanted to save waits here until they are back: one book id and the time, in this tab's
// session storage, for as long as the server lets a sign-in take. It counts only on that one return, which the address says (`back=save`): a page
// that is opened in any other way can belong to somebody who signed in elsewhere. SignInProvider drops it in every other case, and the Save button
// of that book takes it.

export const PENDING_SAVE_KEY = "ps:pending-save";
/** The same ten minutes as the sign-in itself (FLOW_SECONDS, backend/app/api/auth.py). */
export const PENDING_SAVE_MS = 10 * 60 * 1000;

/** In the address that the server sends the person back to, and there as long as the save waits, so that a reload does not lose it. */
const MARK = "back=save";
const isMarked = (href: string) => (href.split("?", 2)[1] ?? "").split("&").includes(MARK);
const here = () => (typeof window === "undefined" ? "" : (window.location?.search ?? ""));

/** A path-and-query (or a query alone) without the mark. Everything else stays as it is written. */
export function withoutMark(href: string): string {
  if (!isMarked(href)) return href;
  const query = href.indexOf("?");
  const rest = href.slice(query + 1).split("&").filter((piece) => piece !== MARK);
  return href.slice(0, query) + (rest.length ? `?${rest.join("&")}` : "");
}
/** The page to come back to, for the sign-in that began with Save. */
export const backToSave = (next: string): string => {
  const plain = withoutMark(next);
  return `${plain}${plain.includes("?") ? "&" : "?"}${MARK}`;
};
/** An address that a page gives itself while the save may still wait: with the mark when it is there now. */
export const keepMark = (href: string): string => (isMarked(here()) ? backToSave(href) : href);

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
  if (!isMarked(here())) return;
  // after Next has begun, with no state of ours: SignInNotice says why
  window.setTimeout(() => {
    const { pathname, search, hash } = window.location;
    if (isMarked(search)) window.history.replaceState(null, "", `${pathname}${withoutMark(search)}${hash}`);
  }, 0);
}

/** The book that waits for this return, without taking it. */
export function leftSave(now: number): string | null {
  if (!isMarked(here())) return null;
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
