import type { FeedItem } from "@/lib/api";

/** The list with the new manga after the ones that are there. A book that is there already stays where it is and is not shown twice. */
export function append(have: FeedItem[], more: FeedItem[]): FeedItem[] {
  const known = new Set(have.map((i) => i.book_id));
  return [...have, ...more.filter((i) => !known.has(i.book_id) && known.add(i.book_id))];
}

/** Only the current card and its two neighbours are drawn; every other card is an empty box of the same height. */
export const holdsArt = (index: number, current: number): boolean => Math.abs(index - current) <= 1;

/** Ask for the next ones from the third card before the end. */
export const wantsMore = (current: number, count: number, cursor: string | null): boolean => cursor !== null && current >= count - 3;

/** What a sideways drag of `dx` px does to a page `width` px wide: 1 the next page (to the left), -1 the one before, 0 back to its place. */
export function dragTurns(dx: number, width: number): -1 | 0 | 1 {
  if (Math.abs(dx) <= Math.max(48, width / 3)) return 0;
  return dx < 0 ? 1 : -1;
}

/** The page a card stands on: the one asked for when it is drawn, else the first drawn one. */
export const pageShown = (item: FeedItem, wanted: number | undefined): number => (wanted !== undefined && item.pages.includes(wanted) ? wanted : item.pages[0]);

/** The drawn page after (1) or before (-1) this one; null at the ends. `pages` can have gaps. */
export const turned = (pages: number[], page: number, by: -1 | 1): number | null => pages[pages.indexOf(page) + by] ?? null;

/** The address of a place in the feed. */
export const feedHref = (bookId: string, page?: number): string => `/feed?${new URLSearchParams({ book: bookId, ...(page ? { page: String(page) } : {}) })}`;

/** The manga after this one, as the feed has it. */
export const nextMangaHref = (bookId: string): string => `${feedHref(bookId)}&after=1`;

/** The place an address names. `after`: not this manga but the one after it. */
export function readFeedPlace(search: string): { book: string | null; page: number; after: boolean } {
  const query = new URLSearchParams(search);
  const page = Number(query.get("page"));
  return { book: query.get("book") || null, page: Number.isInteger(page) && page > 0 ? page : 1, after: query.get("after") === "1" };
}

/** The card after this book in a list that was opened at it. The list is the top of the feed when the book is not in it: then it is the first card. */
export const cardAfter = (items: FeedItem[], bookId: string): 0 | 1 => (items[0]?.book_id === bookId ? 1 : 0);
