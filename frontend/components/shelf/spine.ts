import type { EditionSummary, LibraryBook } from "@/lib/api";
import { VISITOR } from "@/lib/words";

/**
 * The shelf's own view of an edition: the API summary, plus what the shelf reads from a running edition's page list
 * (ShelfScreen.load). Frontend only: the API type does not change.
 */
export type ShelfEdition = EditionSummary & {
  /** Page 1 itself is drawn. Known only while the edition runs (the shelf reads its pages); undefined otherwise. */
  page_one_ready?: boolean;
};

/** A book on the shelf, with the shelf's view of its latest edition. A LibraryBook is one (the extra field is optional). */
export type ShelfBook = Omit<LibraryBook, "latest_edition"> & { latest_edition: ShelfEdition | null };

/** What a spine on the stand shows. ("saved" joins in step 3.) */
export type SpineState = "finished" | "drawing" | "stopped" | "unreadable" | "not-drawn";

export type SpineColour = "green" | "sky" | "sun" | "ink" | "cream";

export const SPINE_COLOURS: readonly SpineColour[] = ["green", "sky", "sun", "ink", "cream"];

/** Standard 32-bit FNV-1a over the string's UTF-16 code units. */
function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function spineState(book: LibraryBook): SpineState {
  if (book.status === "failed") return "unreadable";
  if (book.status === "uploaded" || book.status === "parsing") return "not-drawn";
  const edition = book.latest_edition;
  if (!edition) return "not-drawn";
  switch (edition.status) {
    case "queued":
    case "understanding":
    case "planning":
    case "drawing":
      return "drawing";
    case "complete":
    case "completed_with_failures":
      return "finished";
    case "cancelled":
    case "failed":
      return "stopped";
    case "awaiting_plan_review":
    default:
      return "not-drawn";
  }
}

const READY_STAGES: ReadonlySet<string> = new Set(["queued", "understanding", "planning"]);

/**
 * A drawing book that has no page count to show yet: its edition waits, reads the book or plans the pages (a resumed run
 * waiting to start included), or it draws with no pages planned. Its tip says "Getting ready to draw", never "0 of 0".
 */
export function gettingReady(book: LibraryBook): boolean {
  if (spineState(book) !== "drawing") return false;
  const edition = book.latest_edition!;
  return READY_STAGES.has(edition.status) || !(edition.page_total > 0);
}

/** A finished book with fewer pages drawn than planned (an edition that completed with failures). */
export function finishedShort(book: LibraryBook): boolean {
  const edition = book.latest_edition;
  return spineState(book) === "finished" && !!edition && edition.pages_accepted < edition.page_total;
}

/** The tip shown when a spine is lifted. */
export function spineWord(book: LibraryBook): string {
  const edition = book.latest_edition;
  switch (spineState(book)) {
    case "finished":
      // a book finished with pages missing says how many were drawn of the planned total
      if (finishedShort(book)) return `Finished · ${edition!.pages_accepted} of ${edition!.page_total} pages`;
      return `Finished · ${edition!.page_total} ${edition!.page_total === 1 ? "page" : "pages"}`;
    case "drawing":
      if (gettingReady(book)) return "Getting ready to draw";
      return `Drawing now · ${edition!.pages_accepted} of ${edition!.page_total}`;
    case "stopped":
      // stopped before any page was planned: no count to give
      if (!(edition!.page_total > 0)) return "Stopped";
      return `Stopped · ${edition!.pages_accepted} of ${edition!.page_total}`;
    case "unreadable":
      return "Couldn’t read the PDF";
    case "not-drawn":
      if (book.status === "uploaded" || book.status === "parsing") return "Reading the PDF";
      // the plan is the maker's to review: anyone else sees a book that is not drawn yet (VisitorBook treats review as "before")
      if (edition?.status === "awaiting_plan_review" && book.can_make) return "Plan ready to review";
      return "Not drawn yet";
  }
}

export function spineLabel(book: LibraryBook): string {
  const who = book.author ? `${book.title}, ${book.author}` : book.title;
  // a private book says so: the padlock on the spine is a picture, the name is what a screen reader hears
  return `${who}. ${spineWord(book)}. ${book.visibility === "private" ? `${VISITOR.privateWord} ` : ""}Press Enter to pick up.`;
}

/**
 * Whether the spine should fetch page 1 for its page band: a finished, drawing or stopped book with a page drawn, unless
 * the shelf knows page 1 is not drawn yet (four pages draw at once, so pages 2 to 4 often come first).
 */
export function pageOneWanted(book: ShelfBook): boolean {
  const state = spineState(book);
  const edition = book.latest_edition;
  if (!edition || !(state === "finished" || state === "drawing" || state === "stopped")) return false;
  return edition.pages_accepted > 0 && edition.page_one_ready !== false;
}

/**
 * Asks the page band to fetch page 1 again after a try that found it not drawn: changes when page 1 is drawn or the edition
 * moves on (finishes, stops), not with the count (the shelf polls every 4 s).
 */
export function pageOneKey(book: ShelfBook): string {
  const edition = book.latest_edition;
  return edition ? `${edition.status}:${edition.page_one_ready === undefined ? "?" : String(edition.page_one_ready)}` : "";
}

/** How much of a drawing book is inked, 0..1. */
export function inkedFraction(book: LibraryBook): number {
  const edition = book.latest_edition;
  if (!edition || !(edition.page_total > 0)) return 0;
  const fraction = edition.pages_accepted / edition.page_total;
  if (!Number.isFinite(fraction)) return 0;
  return Math.min(1, Math.max(0, fraction));
}

export function spineColour(bookId: string): SpineColour {
  return SPINE_COLOURS[fnv1a32(bookId) % SPINE_COLOURS.length];
}

/** Spine width in px. Finished, drawing and stopped spines grow with the planned page total. */
export function spineWidth(book: LibraryBook, phone: boolean): number {
  let desktop: number;
  switch (spineState(book)) {
    case "finished":
    case "drawing":
    case "stopped": {
      const total = book.latest_edition?.page_total;
      const pages = typeof total === "number" && Number.isFinite(total) && total > 0 ? total : 0;
      desktop = Math.min(150, Math.round(52 + 1.1 * pages));
      break;
    }
    case "unreadable":
      desktop = 80;
      break;
    case "not-drawn":
    default:
      desktop = 90;
  }
  return phone ? Math.max(44, Math.round(desktop * 0.65)) : desktop;
}

/** Title size on the hero card (px). */
export function heroTitleSize(title: string, phone: boolean): number {
  const long = title.length > 24;
  if (phone) return long ? 24 : 30;
  return long ? 52 : 72;
}
