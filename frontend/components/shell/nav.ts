import type { Features } from "@/lib/features";
import type { MeState } from "@/lib/me";
import { shelfLabel } from "@/lib/words";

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

const FEED: NavItem = { id: "feed", label: "Feed", href: "/feed" };
const shelf = (canMake: boolean): NavItem => ({ id: "shelf", label: shelfLabel(canMake), href: "/" });
const SETTINGS: NavItem = { id: "settings", label: "Settings", href: "/settings" };
const MAKE: NavItem = { id: "make", label: "Make", href: "/upload" };
/** On the phone Settings is "You". It stays Settings until accounts exist. */
const YOU: NavItem = { id: "settings", label: "You", href: "/settings" };

/**
 * The links in the desktop rail. "Make your own manga" is the separate button below them.
 * `canMake` is `me.status === "ready" && me.canMake`: the shelf is "My shelf" for the maker only, and "Shelf" until the server has answered.
 */
export function railItems(f: Features, canMake: boolean): NavItem[] {
  return [...(f.feed ? [FEED] : []), shelf(canMake), SETTINGS];
}

/** The tabs of the phone bar: Feed (when on), the shelf, the raised Make button (makeSlot), You. Same `canMake` as the rail. */
export function tabItems(f: Features, make: MakeSlot, canMake: boolean): NavItem[] {
  const slot: NavItem[] = make === "shown" ? [MAKE] : make === "empty" ? [{ ...MAKE, empty: true }] : [];
  return [...(f.feed ? [FEED] : []), shelf(canMake), ...slot, YOU];
}

/** Which item is the current page. The shelf covers / and the book pages; the reader has no shell. */
export function currentNav(pathname: string | null): NavId | null {
  if (!pathname) return null;
  if (pathname === "/" || pathname === "/books" || pathname.startsWith("/books/")) return "shelf";
  if (pathname === "/upload" || pathname.startsWith("/upload/")) return "make";
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings";
  if (pathname === "/feed" || pathname.startsWith("/feed/")) return "feed";
  return null;
}
