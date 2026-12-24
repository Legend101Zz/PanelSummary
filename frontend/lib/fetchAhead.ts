/** The pages with no book in their address. */
const PAGES = new Set(["/shelf", "/feed", "/settings", "/upload", "/privacy", "/welcome"]);

/**
 * `prefetch` for a link: true for these pages, so that a move to one shows at once. Every page is rendered per request (middleware.ts), and Next fetches
 * only the loading screen of such a page ahead unless it is told otherwise. A book's page stays with Next's default: a shelf links to many.
 */
export const fetchAhead = (href: string): true | undefined => PAGES.has(href.split(/[?#]/, 1)[0]) || undefined;
