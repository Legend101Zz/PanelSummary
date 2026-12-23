import type { BookDetail, EditionStatus } from "@/lib/api";
import { madeByWho } from "@/lib/words";

/**
 * FIN follows a manga that is finished: every page was tried, whether or not each one was drawn.
 * A manga that is still being made, stopped, cancelled or failed has no ending to show, so Next on its
 * last drawn page behaves as before.
 */
export function canShowFin(status: EditionStatus | null | undefined): boolean {
  return status === "complete" || status === "completed_with_failures";
}

/**
 * The line under FIN: the book, the number of drawn pages and who made it: "made by you" when the person reading made it,
 * "made by @handle" otherwise. `madeBy` is null while the book is not known yet (nothing is guessed).
 */
export function finLine(title: string, pages: number, madeBy: { mine: boolean; owner_handle: string | null } | null = null): string {
  const who = madeBy ? madeByWho(madeBy.mine, madeBy.owner_handle) : "";
  return [title, `${pages} ${pages === 1 ? "page" : "pages"}`, who].filter(Boolean).join(" · ");
}

/**
 * The sentence under the line. `drawn` is the number of pages that were drawn and so could be read; `missing` the pages
 * of the plan that were not drawn. Every page drawn: "You read all 18 pages." (one page: "You read the one page."). Some missing: "You read the 6 drawn pages. 2 pages are missing."
 */
export function finSentence(drawn: number, missing: number): string {
  const pages = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;
  if (missing <= 0) return drawn === 1 ? "You read the one page." : `You read all ${pages(drawn)}.`;
  return `You read the ${drawn} drawn ${drawn === 1 ? "page" : "pages"}. ${pages(missing)} ${missing === 1 ? "is" : "are"} missing.`;
}

/** Whether FIN has Save: on somebody else's manga that is there for everyone. The server keeps no other one on a shelf, not even for the site owner, who can read them all. */
export const canSave = (book: BookDetail | null): book is BookDetail => !!book && !book.mine && book.visibility === "public" && !book.undrawn;
