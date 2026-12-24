/** The addresses of what people share: a public manga is at /m/{book} and /m/{book}/{page}, what a secret link opens is at /s/{link}. */

/** Page 1 is the manga itself. */
export const sharedHref = (bookId: string, page = 1): string => (page > 1 ? `/m/${bookId}/${page}` : `/m/${bookId}`);

export const linkHref = (link: string): string => `/s/${link}`;

/** The page an address asks for: anything that is no page number asks for page 1. Whether that page is drawn is another question. */
export const pageAsked = (piece: string | undefined): number => (/^[1-9]\d{0,3}$/.test(piece ?? "") ? Number(piece) : 1);

export const isBookId = (text: string): boolean => /^[0-9a-f]{24}$/.test(text);
/** What the server makes them of (backend/app/links.py). */
export const isLink = (text: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(text);

/**
 * A page whose own address is a secret. It must not go out from there: no other page and no log of theirs or ours may be told where the reader comes
 * from (middleware.ts, WholeWays.tsx, fetchAhead.ts, nextForSignIn).
 */
export function underLink(pathname: string): boolean {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // not to be decoded: as it is written
  }
  return /^\/s(\/|$)/.test(path);
}
