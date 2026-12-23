// The remembered view: whether this browser last saw a guest, a member or the maker.
// The browser keeps it in localStorage ('ps-view'); a blocking script in <head> sets data-view on <html>
// before the first paint, so CSS can size empty space while /auth/me has not answered yet.
//
// THE SAFETY RULE: the remembered view sizes empty space and nothing else. No control, no word and no
// data ever comes from it. Controls appear only once /auth/me has answered (useMe / useCanMake).
// React code never reads data-view or the key. A source test (view.test.ts) fails when any other file
// names ps-view or data-view in any quoting, reads a dataset "view" (dot, optional chaining, bracket or
// destructuring), or names anything exported here, except the one name each of me.tsx (rememberView),
// api.ts (forgetView), the root layout (VIEW_SCRIPT), and the shelf and the book page (rememberLast) needs.
// It reads source text only: it cannot see a key built at run time, so reviews still look for that.
//
// Two pages can be much taller or shorter for the same person, so what each was the last time is kept beside
// the view, under the same rule: 'ps-view-shelf' and 'ps-view-book' (LastSeen below).

import type { MeData } from "@/lib/me";

export type RememberedView = "maker" | "member" | "guest";

export const VIEW_KEY = "ps-view";

/** Anything that is not "maker" or "member" is a guest. */
export function parseView(raw: string | null | undefined): RememberedView {
  return raw === "maker" || raw === "member" ? raw : "guest";
}

/** The view an answer shows. Only a ready answer has one: loading and offline answers say nothing about who this is. */
export function viewOf(me: Pick<MeData, "status" | "user" | "canMake">): RememberedView | null {
  if (me.status !== "ready") return null;
  if (!me.user) return "guest";
  return me.canMake ? "maker" : "member";
}

type Root = Pick<Element, "setAttribute">;

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // reading the property itself can throw when storage is blocked
  }
}

function defaultRoot(): Element | null {
  return typeof document === "undefined" ? null : document.documentElement;
}

function paint(view: RememberedView, root: Root | null): void {
  try {
    root?.setAttribute("data-view", view);
  } catch {
    /* nothing to size */
  }
}

/**
 * What a page was when this browser last saw it, where that is not the ordinary one (null). The shelf: "first", nothing made yet; "saved", only
 * what was saved from the feed. A book page: "other", a book that this person can't draw more of.
 */
interface LastSeen {
  shelf: "first" | "saved" | null;
  book: "other" | null;
}

/** Once the page is there: size its loading view by it the next time. Never throws. */
export function rememberLast<P extends keyof LastSeen>(page: P, kind: LastSeen[P], storage?: Storage | null, root?: Element | null): void {
  try {
    const s = storage === undefined ? defaultStorage() : storage;
    if (kind) s?.setItem(`${VIEW_KEY}-${page}`, kind);
    else s?.removeItem(`${VIEW_KEY}-${page}`);
  } catch {
    /* as above: until the page closes */
  }
  paintLast(page, kind, root === undefined ? defaultRoot() : root);
}

function paintLast(page: keyof LastSeen, kind: string | null, root: Root | null): void {
  try {
    root?.setAttribute(`data-view-${page}`, kind ?? "");
  } catch {
    /* nothing to size */
  }
}

/** On a ready answer: keep the view for the next visit and size this page by it. Loading and offline answers change nothing. Never throws. */
export function rememberView(me: Pick<MeData, "status" | "user" | "canMake">, storage?: Storage | null, root?: Element | null): void {
  const view = viewOf(me);
  if (!view) return;
  try {
    (storage === undefined ? defaultStorage() : storage)?.setItem(VIEW_KEY, view);
  } catch {
    /* storage can be blocked (private mode): the view then lasts until the page closes */
  }
  paint(view, root === undefined ? defaultRoot() : root);
}

/** After sign-out or account deletion: the next visit starts as a guest's. Never throws. */
export function forgetView(storage?: Storage | null, root?: Element | null): void {
  try {
    const s = storage === undefined ? defaultStorage() : storage;
    for (const key of [VIEW_KEY, `${VIEW_KEY}-shelf`, `${VIEW_KEY}-book`]) s?.removeItem(key);
  } catch {
    /* nothing stored that we can reach */
  }
  const page = root === undefined ? defaultRoot() : root;
  paint("guest", page);
  paintLast("shelf", null, page);
  paintLast("book", null, page);
}

/**
 * The blocking script for <head> of the root layout, run with the theme script. It sets data-view before
 * the first paint. Keep it tiny and keep the try/catch: storage can throw. It is wrapped in a function so it leaves no global holding the stored string. Anything but maker or member is guest;
 * of what the shelf and a book page were the last time only the kinds of LastSeen are set.
 */
export const VIEW_SCRIPT = `(function(){var d=document.documentElement;try{var s=localStorage,v=s.getItem("${VIEW_KEY}");d.setAttribute("data-view",v==="maker"||v==="member"?v:"guest");v=s.getItem("${VIEW_KEY}-shelf");if(v==="first"||v==="saved")d.setAttribute("data-view-shelf",v);v=s.getItem("${VIEW_KEY}-book");if(v==="other")d.setAttribute("data-view-book",v)}catch(e){d.setAttribute("data-view","guest")}})()`;
