import type { EditionStatus } from "@/lib/api";

/**
 * FIN follows a manga that is finished: every page was tried, whether or not each one was drawn.
 * A manga that is still being made, stopped, cancelled or failed has no ending to show, so Next on its
 * last drawn page behaves as before.
 */
export function canShowFin(status: EditionStatus | null | undefined): boolean {
  return status === "complete" || status === "completed_with_failures";
}

/** The line under FIN: the book, the page count and who made it. */
export function finLine(title: string, pages: number): string {
  return `${title} · ${pages} ${pages === 1 ? "page" : "pages"} · made by you`;
}
