import { isDrawn, type BookAccess, type EditionDetail } from "@/lib/api";

/**
 * The part that a link names when somebody shares this one: this one when its first page is drawn, else the one that others see now, or none. With a part
 * that has no first page yet the link would open another one today, and this one later. A link that was sent stays what it was.
 */
export const partToShare = (edition: Pick<EditionDetail, "id" | "pages"> | null, book: Pick<BookAccess, "feed_edition_id"> | null): string | null =>
  edition && isDrawn(edition.pages, 1) ? edition.id : (book?.feed_edition_id ?? null);
