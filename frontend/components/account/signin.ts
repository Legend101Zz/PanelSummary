// The address of the page and the `signin` piece the server adds when it sends the person back.
// Pure: no window, no router. Names and values are compared DECODED, the way URLSearchParams reads them
// (a plus is a space, %73ignin is signin, a piece that does not decode is just some other piece),
// but every piece that stays is written back exactly as it came: nothing is re-encoded.

import { underLink } from "@/lib/shareAddress";

/** Decode like URLSearchParams does for one name or value. A piece that does not decode comes back as it is. */
function decode(piece: string): string {
  const spaced = piece.replace(/\+/g, " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

const nameOf = (piece: string): string => {
  const eq = piece.indexOf("=");
  return decode(eq < 0 ? piece : piece.slice(0, eq));
};
const valueOf = (piece: string): string => {
  const eq = piece.indexOf("=");
  return eq < 0 ? "" : decode(piece.slice(eq + 1));
};

/** The query pieces of a search string (with or without the leading ?), empty ones left out. */
function pieces(search: string): string[] {
  return (search.startsWith("?") ? search.slice(1) : search).split("&").filter((p) => p !== "");
}

const isSignin = (piece: string): boolean => nameOf(piece) === "signin";

/** The page to come back to after signing in: the path plus the query without any `signin` piece. */
export function currentNext(pathname: string, search: string): string {
  const rest = pieces(search).filter((p) => !isSignin(p));
  return rest.length > 0 ? `${pathname}?${rest.join("&")}` : pathname;
}

/** What the server says about the sign-in that just ended: the last `signin` value, or null for anything else. */
export function signinResult(search: string): "closed" | "failed" | null {
  const all = pieces(search).filter(isSignin);
  const last = all.length > 0 ? valueOf(all[all.length - 1]) : null;
  return last === "closed" || last === "failed" ? last : null;
}

/** A path-and-query or a full URL without any `signin` piece. The fragment, if there is one, stays. */
export function withoutSigninParam(href: string): string {
  const hashAt = href.indexOf("#");
  const hash = hashAt < 0 ? "" : href.slice(hashAt);
  const beforeHash = hashAt < 0 ? href : href.slice(0, hashAt);
  const qAt = beforeHash.indexOf("?");
  if (qAt < 0) return href;
  const base = beforeHash.slice(0, qAt);
  const rest = pieces(beforeHash.slice(qAt + 1)).filter((p) => !isSignin(p));
  return base + (rest.length > 0 ? `?${rest.join("&")}` : "") + hash;
}

/** The longest `next` the server takes (it sends the person to `/` for a longer one). */
export const MAX_NEXT_LENGTH = 512;

/**
 * Whether the path-change effect closes the dialog: only when it is open and was opened on another path than the current one.
 * A page that opens it on mount (also after a client move, where this effect runs after the page's own) opened it on the current path.
 */
export function dialogClosesOnPath(openedAt: string | null, pathname: string | null): boolean {
  return openedAt !== null && openedAt !== pathname;
}

/**
 * The page to come back to, kept short enough for the server: the path alone when path and query are too long, `/` when even the path is.
 * From a page that a secret link opened it is the feed: that address may not go along to Google and back.
 */
export function nextForSignIn(pathname: string, search: string): string {
  if (underLink(pathname)) return "/feed";
  const full = currentNext(pathname, search);
  if (full.length <= MAX_NEXT_LENGTH) return full;
  return pathname.length <= MAX_NEXT_LENGTH ? pathname : "/";
}

/** The notice as the page holds it: what to say (a sign-in that did not finish, or an account that was deleted), and the path it was shown on. */
export type ShownNotice = { result: "closed" | "failed" | "deleted"; at: string | null } | null;

/** The notice is said once: it is gone as soon as the path differs from the one it was shown on, and stays gone when the person comes back. */
export function noticeAfterMove<T extends ShownNotice>(shown: T, pathname: string | null): T | null {
  return shown && shown.at !== pathname ? null : shown;
}
