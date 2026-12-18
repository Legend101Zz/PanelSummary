import type { Features } from "@/lib/features";

export type NavId = "feed" | "shelf" | "make" | "settings";

export interface NavItem {
  id: NavId;
  label: string;
  href: string;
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

/** The tabs of the phone bar: Feed (when on), My shelf, the raised Make button, You. */
export function tabItems(f: Features): NavItem[] {
  return [...(f.feed ? [FEED] : []), SHELF, MAKE, YOU];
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
