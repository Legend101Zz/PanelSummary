/** Per-viewer preferences kept in this browser (localStorage). They are never sent to the server, except as request flags. */
const REVIEW_PLAN_KEY = "ps-review-plan";

/** True when this viewer wants to check the plan before drawing (decision D24). Null when the viewer never chose: use the server default from GET /status. */
export function readReviewPlan(): boolean | null {
  try {
    const v = window.localStorage.getItem(REVIEW_PLAN_KEY);
    return v === "1" ? true : v === "0" ? false : null;
  } catch {
    return null;
  }
}

export function writeReviewPlan(on: boolean): void {
  try {
    window.localStorage.setItem(REVIEW_PLAN_KEY, on ? "1" : "0");
  } catch {
    // Storage is blocked: the choice lasts for this page only.
  }
}

/** Whose model key draws this person's manga: ours (the free pages) or their own. The choice only; a key of their own is in lib/ownKey/keyStore.ts. */
export type DrawWith = "ours" | "own";
const DRAW_WITH_KEY = "ps-draw-with";

export function drawWith(): DrawWith {
  try {
    return window.localStorage.getItem(DRAW_WITH_KEY) === "own" ? "own" : "ours";
  } catch {
    return "ours";
  }
}

export function setDrawWith(choice: DrawWith): void {
  try {
    window.localStorage.setItem(DRAW_WITH_KEY, choice);
  } catch {
    // Storage is blocked: the choice lasts for this page only.
  }
}

/** How the reader shows a book: "page" is a whole page at a time, "panel" is panel by panel. Kept in this browser (position.ts preferences). */
export type ReaderMode = "page" | "panel";
export const READER_MODE_PREF = "reader-mode";
/** Narrower than this and the reader opens panel by panel until the viewer chooses. */
export const READER_PANEL_WIDTH = 700;

/** The mode the reader opens in: the saved one, else panel by panel on a narrow screen and a whole page on a wide one. */
export function resolveReaderMode(saved: string | null, viewportWidth: number): ReaderMode {
  return saved === "page" || saved === "panel" ? saved : viewportWidth < READER_PANEL_WIDTH ? "panel" : "page";
}
