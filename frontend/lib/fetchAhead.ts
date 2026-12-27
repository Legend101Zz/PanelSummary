import { underLink } from "./shareAddress";

/** The pages with no book in their address. */
const PAGES = new Set(["/shelf", "/feed", "/settings", "/upload", "/privacy", "/welcome"]);

/**
 * `prefetch` for a link: true for these pages, so that a move to one shows at once. Every page is rendered per request (middleware.ts), and Next fetches
 * only the loading screen of such a page ahead unless it is told otherwise. A book's page stays with Next's default: a shelf links to many.
 * Nothing at all is fetched ahead from a page that a secret link opened: with each of its requests Next's router tells the server the address it is on.
 */
export const fetchAhead = (href: string): boolean | undefined =>
  typeof window !== "undefined" && underLink(window.location?.pathname ?? "") ? false : PAGES.has(href.split(/[?#]/, 1)[0]) || undefined;
