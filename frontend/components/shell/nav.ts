import type { Features } from "@/lib/features";
import type { MeState } from "@/lib/me";
import { FEED as FEED_WORDS, shelfLabel } from "@/lib/words";

export type NavId = "feed" | "shelf" | "make" | "settings";

export interface NavItem {
  id: NavId;
  label: string;
  href: string;
  /** The place of this item is kept but nothing is drawn in it (the Make button while we do not know who this is). */
  empty?: boolean;
}

/**
 * Where "Make your own manga" stands: `shown` for the person who can make, and for a guest who could once signed in (anyone may sign in and
 * making is open; /upload asks them to sign in). `empty` while we do not know who this is (loading, or the server did not answer) and for a
 * guest who is not offered it: its place is kept, so nothing jumps when the answer comes. `none` for a member who cannot make.
 */
export type MakeSlot = "shown" | "empty" | "none";

export function makeSlot(me: Pick<MeState, "status" | "canMake" | "user" | "signup" | "google" | "making">): MakeSlot {
  if (me.status !== "ready") return "empty";
  if (me.canMake) return "shown";
  if (me.user) return "none";
  return me.signup === "open" && me.google && me.making === "open" ? "shown" : "empty";
}

const FEED: NavItem = { id: "feed", label: FEED_WORDS.label, href: "/feed" };
const shelf = (signedIn: boolean): NavItem => ({ id: "shelf", label: shelfLabel(signedIn), href: "/shelf" });
const SETTINGS: NavItem = { id: "settings", label: "Settings", href: "/settings" };
const MAKE: NavItem = { id: "make", label: "Make", href: "/upload" };
/** Where a person begins a manga, when Make is shown to them; else null. A guest is asked to sign in there. */
export const makeHref = (me: Parameters<typeof makeSlot>[0]): string | null => (makeSlot(me) === "shown" ? MAKE.href : null);
/** On the phone Settings is "You". It stays Settings until accounts exist. */
const YOU: NavItem = { id: "settings", label: "You", href: "/settings" };

/** Where the name of the site leads: where `/` does (app/route.ts), without the way over it. The feed also while we do not know who this is. */
export const homeHref = (me: Pick<MeState, "status" | "user">): string => (me.status === "ready" && me.user ? "/shelf" : "/feed");

/**
 * The links in the desktop rail. "Make your own manga" is the separate button below them.
 * `signedIn` (useSignedIn): the shelf is "My shelf" for a signed-in person, and "Shelf" for a guest and until the server has answered.
 */
export function railItems(f: Features, signedIn: boolean): NavItem[] {
  return [...(f.feed ? [FEED] : []), shelf(signedIn), SETTINGS];
}

/** The tabs of the phone bar: Feed (when on), the shelf, the raised Make button (makeSlot), You. Same `signedIn` as the rail. */
export function tabItems(f: Features, make: MakeSlot, signedIn: boolean): NavItem[] {
  const slot: NavItem[] = make === "shown" ? [MAKE] : make === "empty" ? [{ ...MAKE, empty: true }] : [];
  return [...(f.feed ? [FEED] : []), shelf(signedIn), ...slot, YOU];
}

/** Which item is the current page. The shelf covers the book pages too; the reader has no shell. */
export function currentNav(pathname: string | null): NavId | null {
  if (!pathname) return null;
  if (pathname === "/shelf" || pathname === "/books" || pathname.startsWith("/books/")) return "shelf";
  if (pathname === "/upload" || pathname.startsWith("/upload/")) return "make";
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings";
  if (pathname === "/feed" || pathname.startsWith("/feed/")) return "feed";
  return null;
}
