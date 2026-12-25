/**
 * The addresses of what people share: a public manga is at /m/{book} and /m/{book}/{page}, what a secret link opens is at /s/{link}. Each can name the part
 * of the manga (the edition) that it was made from, so a link that was sent opens that one for ever: `?part=`.
 */
const withPart = (address: string, part: string | null | undefined): string => (part ? `${address}?part=${part}` : address);

/** Page 1 is the manga itself. */
export const sharedHref = (bookId: string, page = 1, part?: string | null): string => withPart(page > 1 ? `/m/${bookId}/${page}` : `/m/${bookId}`, part);
export const linkHref = (link: string, part?: string | null): string => withPart(`/s/${link}`, part);

/** The picture beside a link in a chat, under the address of the API (backend/app/api/cards.py): of a public manga or one page of it, and of what a secret link opens. */
export const cardPath = (bookId: string, page: number, part?: string | null): string => withPart(`/cards${sharedHref(bookId, page)}.png`, part);
export const linkCardPath = (card: string, part?: string | null): string => withPart(`/cards/s/${card}.png`, part);

/** The page an address asks for: anything that is no page number asks for page 1. Whether that page is drawn is another question. */
export const pageAsked = (piece: string | undefined): number => (/^[1-9]\d{0,3}$/.test(piece ?? "") ? Number(piece) : 1);

/** A part's id is of the same kind. */
export const isBookId = (text: string): boolean => /^[0-9a-f]{24}$/.test(text);
/** The part that an address names, when it can be one. Two are as none, as they are for the picture. Whether it is one of this very manga, `isPartOf` says. */
export function partAsked(sent: string | string[] | undefined): string | null {
  const [part, ...more] = [sent ?? []].flat();
  return part && !more.length && isBookId(part) ? part : null;
}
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
