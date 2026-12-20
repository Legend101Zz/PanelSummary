import type { Features } from "@/lib/features";
import type { MeState } from "@/lib/me";

export type NavId = "feed" | "shelf" | "make" | "settings";

export interface NavItem {
  id: NavId;
  label: string;
  href: string;
  /** The place of this item is kept but nothing is drawn in it (the Make button while we do not know who this is). */
  empty?: boolean;
}

/**
 * Where "Make your own manga" stands: `shown` for the person who can make, `empty` while we do not know who this is
 * (loading, or the server did not answer: its place is kept so nothing jumps), `none` for everyone else.
 */
export type MakeSlot = "shown" | "empty" | "none";

export function makeSlot(me: Pick<MeState, "status" | "canMake">): MakeSlot {
  if (me.status !== "ready") return "empty";
  return me.canMake ? "shown" : "none";
}

const FEED: NavItem = { id: "feed", label: "Feed", href: "/feed" };
const SHELF: NavItem = { id: "shelf", label: "My shelf", href: "/" };
const SETTINGS: NavItem = { id: "settings", label: "Settings", href: "/settings" };
const MAKE: NavItem = { id: "make", label: "Make", href: "/upload" };
/** On the phone Settings is "You". It stays Settings until accounts exist. */
const YOU: NavItem = { id: "settings", label: "You", href: "/settings" };

/** The links in the desktop rail. "Make your own manga" is the separate button below them. */
export function railItems(f: Features): NavItem[] {
  return [...(f.feed ? [FEED] : []), SHELF, SETTINGS];
}

/** The tabs of the phone bar: Feed (when on), My shelf, the raised Make button (only for the person who can make), You. */
export function tabItems(f: Features, make: MakeSlot = "shown"): NavItem[] {
  const slot: NavItem[] = make === "shown" ? [MAKE] : make === "empty" ? [{ ...MAKE, empty: true }] : [];
  return [...(f.feed ? [FEED] : []), SHELF, ...slot, YOU];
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
