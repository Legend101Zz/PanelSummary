// The order of the reads of an edition. No React: the page passes in the request.
import type { EditionDetail } from "../../lib/api";

/**
 * The reads of a page's edition, each numbered when it is sent, because the answers can arrive in another order: the page's poll, the look
 * after a paid press and the read after Stop can all be out at once. An answer goes on the page only when it is not older than what the
 * page shows: for the edition on the page, asked for after the last answer used; for another edition (the next part), asked for after the
 * read that brought the one on the page.
 */
export function editionReads(fetchEdition: (editionId: string) => Promise<EditionDetail>) {
  const numbers = new WeakMap<EditionDetail, number>();
  let sent = 0;
  let shown: string | null = null;
  let broughtBy = 0;
  let lastUsed = 0;
  return {
    async read(editionId: string): Promise<EditionDetail> {
      const number = ++sent;
      const edition = await fetchEdition(editionId);
      numbers.set(edition, number);
      return edition;
    },
    /** Whether the page may show this answer. It then counts as shown. An edition that was not read here is never taken. */
    take(edition: EditionDetail): boolean {
      const number = numbers.get(edition) ?? 0;
      if (number <= (edition.id === shown ? lastUsed : broughtBy)) return false;
      if (edition.id !== shown) {
        shown = edition.id;
        broughtBy = number;
      }
      lastUsed = number;
      return true;
    },
    /** The server has just told the page the state in its answer to a write: every read sent before that is older. */
    fence(): void {
      lastUsed = sent;
    },
  };
}
