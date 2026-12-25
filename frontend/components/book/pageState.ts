// Pure logic of the book page: which of the design's states to show, and the badge words of each.
// No React, no DOM. The words come from the design notes (book-page.md section 6).
import { ApiError, isActive, type BookDetail, type EditionDetail, type EditionStatus } from "../../lib/api";

export type BookPageState = "before" | "choose" | "ink" | "review" | "queued" | "drawing" | "ready1" | "stopped" | "partial" | "finished" | "unreadable" | "run-failed";

export interface PageStateOpts {
  /** The owner is choosing sections (the book is longer than one manga). Only matters when there is no edition. */
  choosing: boolean;
  /** Page 1 was accepted during this visit: the "PAGE 1 IS READY!" moment. Only matters while the run is active: it is ignored in the review state and after the run ends (finished, partial, stopped, run-failed). */
  firstPageJustArrived: boolean;
  /**
   * There is nothing to draw this book with: the person has no free page left, or the day's shared budget is used. Only matters when there
   * is no edition: a manga that has begun keeps its own state (its pages, its cover, its ribbon), and the panel says why it cannot go on.
   */
  ink?: boolean;
}

type EditionForState = Pick<EditionDetail, "status" | "pages" | "page_total" | "provider_stop"> & Partial<Pick<EditionDetail, "lane" | "queue">>;

/** A free manga that waits for its turn, or was cut when making closed and keeps its place; and one on the person's own key that waits. The site owner's own waits as it always did ("Waiting to start"). */
export const inLine = (e: Pick<EditionDetail, "status"> & Partial<Pick<EditionDetail, "lane" | "queue">>): boolean => (e.lane === "free" || e.lane === "own_key") && !!e.queue && isActive(e.status);
/** The edition of a run that waits, for the page to draw: a page that was at work when the run was cut waits like the others. */
export const asWaiting = <T extends Pick<EditionDetail, "pages">>(e: T): T => ({ ...e, pages: e.pages.map((p) => (p.status === "drawing" ? { ...p, status: "pending" as const } : p)) });

/** The one place that says what the page shows. Every edition status is handled; a new one must be added here (the `never` check). */
export function bookPageState(book: Pick<BookDetail, "status">, edition: EditionForState | null, opts: PageStateOpts): BookPageState {
  if (book.status === "failed") return "unreadable";
  if (!edition) return opts.ink ? "ink" : opts.choosing ? "choose" : "before";
  if (inLine(edition)) return "queued";
  const status: EditionStatus = edition.status;
  switch (status) {
    case "awaiting_plan_review":
      return "review";
    case "queued":
    case "understanding":
    case "planning":
    case "drawing":
      return opts.firstPageJustArrived ? "ready1" : "drawing";
    case "complete":
      return "finished";
    case "completed_with_failures":
      return "partial";
    case "cancelled":
      return "stopped";
    case "failed":
      return edition.provider_stop || edition.pages.some((p) => p.status === "accepted") ? "stopped" : "run-failed";
    default: {
      // A status this code does not know yet: TypeScript fails here until it is added above. At run time, show it as drawing.
      const unknown: never = status;
      void unknown;
      return "drawing";
    }
  }
}

/**
 * The book page draws its top once, when both the book and its editions have answered: until then it shows the skeleton, so the badge,
 * the state and the buttons never arrive one after another. An editions list that failed or never answers does not count as answered
 * (the page would show the book with no edition, and with it "Generate manga" on a book that may already have a manga): see bookGate.
 * Only an answer, even an empty one, makes the page ready.
 */
export function bookReady(book: BookDetail | null, editionsLoaded: boolean): boolean {
  return book !== null && editionsLoaded;
}

/** How long the book page waits for the editions (the book is there) before it says the book could not be loaded, with Try again. */
export const EDITIONS_STALL_MS = 15000;

/**
 * What the page shows: the skeleton while it waits, the page when bookReady, and, when the book is there but the editions list has not
 * answered for EDITIONS_STALL_MS (`stalled`) or its request failed (`failed`), a message with Try again, never a skeleton for ever and never
 * a paid button on a book whose editions are not known. A book that did not come has its
 * own error (not found, offline), so a stall only counts once there is a book.
 */
export function bookGate(book: BookDetail | null, editionsLoaded: boolean, stalled: boolean, failed = false): "waiting" | "ready" | "stalled" {
  if (bookReady(book, editionsLoaded)) return "ready";
  return book !== null && (stalled || failed) ? "stalled" : "waiting";
}

/** Why the book is not on the page: it is not there (or not for this person), or it could not be loaded (`offline`: the server was not reached). */
export type LoadError = { kind: "notfound" | "error"; offline: boolean } | null;

/**
 * A read of the book failed. A 404 is a book that is not there, also when the page had it before: it was removed in another tab. A later
 * read that fails in another way does not bring it back.
 */
export function afterFailedLoad(before: LoadError, e: unknown): LoadError {
  if (e instanceof ApiError && e.status === 404) return { kind: "notfound", offline: false };
  if (before?.kind === "notfound") return before;
  return { kind: "error", offline: e instanceof ApiError && e.status === 0 };
}

/** How long the page waits for the parts of the book (the list of its parts and Continue) before it draws without them. */
export const PARTS_WAIT_MS = 4000;

/**
 * The parts of the book grow the top (the parts list, Continue), so a book with an edition waits for them with the book and its
 * editions. A request that failed counts as answered (`answered`, set by the caller), and one that stays silent stops holding the page
 * after PARTS_WAIT_MS (`waitedOut`): the page then draws without them, as it did before.
 */
export function partsReady(o: { hasEdition: boolean; answered: boolean; waitedOut: boolean }): boolean {
  return !o.hasEdition || o.answered || o.waitedOut;
}

export type BadgeTone = "plain" | "sky" | "sun" | "warn" | "ink";

/**
 * The badge of a state (book-page.md section 6). The tone is the look of the design's badge:
 * dashed and clear = plain, sky-soft = sky, sun tint = sun (the Stopped badge), warning = warn, ink fill = ink.
 * `missing` is the number of pages not drawn; "partial" says it ("Finished, 2 missing") when it is known, "Finished" when it
 * is 0 (a run that ended with failures but drew every page: the run note says "Every page is drawn."), and "Finished, some
 * missing" only when it is not known. `paused`: the person's own tab was closed, and nothing went wrong.
 */
export function stateBadge(state: BookPageState, opts?: { missing?: number; paused?: boolean }): { text: string; tone: BadgeTone } {
  switch (state) {
    case "before": // 2a: dashed badge "Not drawn yet"
    case "choose": // 2b: the same dashed badge
    case "ink": // the frames of OUT OF INK keep the dashed badge
    case "review": // no frame and no badge in the notes: the plain words
      return { text: "Not drawn yet", tone: "plain" };
    case "queued": // no frame: the first words of its line
      return { text: "In line", tone: "plain" };
    case "drawing": // 2c: sky-soft badge "Drawing now"
      return { text: "Drawing now", tone: "sky" };
    case "ready1": // 2d: the badge is still sky-soft "Drawing now"; "PAGE 1 IS READY!" is a starburst, not a badge
      return { text: "Drawing now", tone: "sky" };
    case "stopped": // 2e: badge "Stopped", background var(--tint-sun)
      return { text: opts?.paused ? "Paused" : "Stopped", tone: "sun" };
    case "partial": // 2f: ink badge "Finished, 2 missing"; every page drawn (key points left out) = "Finished"
      if (opts?.missing === 0) return { text: "Finished", tone: "ink" };
      return { text: opts?.missing ? `Finished, ${opts.missing} missing` : "Finished, some missing", tone: "ink" };
    case "finished": // finished: ink badge "Finished"
      return { text: "Finished", tone: "ink" };
    case "unreadable": // 2g: card badge, 3px border, "Couldn’t read PDF"
      return { text: "Couldn’t read PDF", tone: "warn" };
    case "run-failed": // 2g phone: card badge, 3px border, "Run failed"
      return { text: "Run failed", tone: "warn" };
  }
}
