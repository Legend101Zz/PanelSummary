/**
 * Picking a volume up off the shelf (design notes shell-and-shelf.md B7, B9, B10): the timings, the flight path of the cover,
 * what the picked-up volume offers and the line that says where it stands. Pure: no DOM, no React.
 */
import { actionErrorText, resumeRefusedText } from "@/components/book/bookLogic";
import { classifyFailure } from "@/components/book/startCheck";
import { blockEnds, dayOver, freeRefusal, goOnBlock, type FreeBlock } from "@/components/book/freeLogic";
import { oneWay, waysOn, whoPays } from "@/components/book/goOn";
import { PAIR, type KeyHere } from "@/components/relay/RelayProvider";
import type { Lane, OwnKeyStop, WhoPays } from "@/lib/api";
import { FREE_DAY_ENDED, FREE_NOT_WORKING, IN_LINE, OWN_KEY, PAID_AGAIN, RESUME_UNSURE, SAVED_ROW, VISITOR, failedReason, freeBlockWords, queueLine, ranOutAfter, plural, readButton, stageLine, withNextStep } from "@/lib/words";
import { finishedShort, gettingReady, pageOneWanted, spineColour, spineState, waitsInLine, type ShelfBook, type SpineColour } from "./spine";
import { bookView } from "./views";

export interface PickupTimings {
  /** The flight out of the shelf (ms). */
  out: number;
  /** The flight back into the slot (ms). */
  back: number;
  /** The scrim and the burst fade in (ms). */
  dim: number;
  /** The actions wait this long, then fade and rise (ms). */
  actionsDelay: number;
  /** Reduced motion: the dialog only fades in (ms). */
  fade: number;
}

/** B10 and the style sheet's timing table. With reduced motion there is no flight and no turn, only a 180 ms fade. */
export function pickupTimings(reduced: boolean): PickupTimings {
  return reduced ? { out: 0, back: 0, dim: 0, actionsDelay: 0, fade: 180 } : { out: 540, back: 420, dim: 200, actionsDelay: 320, fade: 0 };
}

/** Focus moves to the first action when the cover lands: 20 ms after the flight (or the fade), as in B10 (560 ms, 200 ms). */
export function focusDelay(t: PickupTimings): number {
  return Math.max(t.out, t.fade) + 20;
}

/** Resume drawing starts a paid run: it ignores any press until this long after the cover lands (a held Enter repeats). */
export const RESUME_GUARD_MS = 400;

/** When the dialog opened, and since when it has offered Resume drawing (performance.now(); null: not yet, or not now). */
export interface ResumeClock {
  openedAt: number | null;
  resumeSince: number | null;
}

/**
 * Too soon to resume? Resume drawing starts a paid run, so a press is ignored until RESUME_GUARD_MS after the later of the
 * cover landing and the button appearing. The Enter that picked the volume up may still be held; a drawing book that stops
 * while it is out puts Resume drawing where See progress was, under a press meant for that.
 */
export function resumeTooSoon(now: number, clock: ResumeClock, t: PickupTimings): boolean {
  if (clock.openedAt === null || clock.resumeSince === null) return true;
  const ready = Math.max(clock.openedAt + Math.max(t.out, t.fade), clock.resumeSince);
  return now < ready + RESUME_GUARD_MS;
}

/** No key is known in this browser: the shelf then offers nothing that needs one. */
export const NO_KEY_HERE: KeyHere = { saved: false, tested_at: null };

/**
 * On whose key a stopped volume goes on when it is pressed here: the first lane that the server names. Null: the book page has to say something first (there is
 * no key in this browser, the key is wrong, today's starts are used up). `undefined` as `who`: the server's own choice, as for every manga before own keys.
 */
export function goesOn(book: ShelfBook, key: KeyHere): { who: WhoPays | undefined } | null {
  const e = book.latest_edition;
  const lanes = e?.go_on_lanes;
  if (!e || !lanes) return { who: undefined };
  const way = oneWay(waysOn({ lanes, lane: lanes[0], stop: e.provider_stop ?? null, goOn: e.go_on, key, refused: null, oursBlocked: false }));
  if (way === "own") return { who: whoPays("own_key", e.pair ?? PAIR) };
  return way === "ours" ? { who: whoPays(lanes[0]) } : null;
}

/** Does the volume offer Resume drawing (a paid run)? */
export function hasResume(actions: readonly VolumeAction[]): boolean {
  return actions.some((a) => a.action === "resume");
}

/** What Resume drawing would resume, and who would pay: the edition's id with the lane, where the server names one. Null when the volume does not offer it. */
export function resumeTarget(book: ShelfBook, key: KeyHere = NO_KEY_HERE): string | null {
  const id = book.latest_edition?.id;
  if (!id || !hasResume(actionsFor(book, null, key))) return null;
  const who = goesOn(book, key)?.who;
  return who ? `${id} ${who.lane}` : id;
}

/**
 * The resume clock after what Resume drawing would resume changed (`before` -> `after`, from resumeTarget): set when it
 * appears, kept while it stays on the same edition and payer, restarted when one of them changes, cleared when it goes.
 */
export function nextResumeSince(since: number | null, before: string | null, after: string | null, now: number): number | null {
  if (after === null) return null;
  return before === after && since !== null ? since : now;
}

/**
 * Armed: the press began on the Resume drawing button itself (its own pointerdown, or its own fresh Enter or Space) after
 * the button appeared. A click with no such start (a touch that began on the link it replaced, a synthetic click) is not.
 * `startedAt` is when the press began (null: no start on this button); `appearedAt` is the resume clock.
 */
export function resumeArmed(startedAt: number | null, appearedAt: number | null): boolean {
  return startedAt !== null && appearedAt !== null && startedAt >= appearedAt;
}

/** A press mark (pointerdown or key down on the button) counts for this long; an older one is a bare click. */
export const RESUME_MARK_MS = 1000;

/**
 * The verdict on a click of Resume drawing.
 * - An armed press (begun on the button, after it appeared, at most RESUME_MARK_MS ago) is judged by when it BEGAN: one
 *   that began inside the time guard (resumeTooSoon) is refused, even if its click comes after.
 * - A bare click (a synthetic click, a touch begun elsewhere, a stale mark; also how some screen readers press a button)
 *   is refused.
 * - A refused press shows the line "Press again to resume drawing."; from then on every press, armed or bare, is refused
 *   until RESUME_GUARD_MS after the line appeared, and the next press after that is taken. So nobody is locked out,
 *   "Press again" is true, and neither a stray tap nor a double tap across the window can start a run.
 * `lineAt` is when the line appeared (null: not shown); the verdict says what it is next (null again once a press is taken).
 */
export function resumePress(
  now: number,
  clock: ResumeClock,
  startedAt: number | null,
  lineAt: number | null,
  t: PickupTimings,
): { accept: boolean; lineAt: number | null } {
  const fresh = startedAt !== null && now - startedAt <= RESUME_MARK_MS ? startedAt : null;
  if (lineAt !== null) {
    // judged by when the press BEGAN (a bare click has no start: its click time)
    const at = fresh ?? now;
    const ok = at - lineAt >= RESUME_GUARD_MS && !resumeTooSoon(at, clock, t);
    return ok ? { accept: true, lineAt: null } : { accept: false, lineAt };
  }
  if (fresh !== null && resumeArmed(fresh, clock.resumeSince) && !resumeTooSoon(fresh, clock, t)) return { accept: true, lineAt: null };
  return { accept: false, lineAt: now };
}

/** What the dialog says when it refuses a press on Resume drawing (too soon, or not begun on the button). */
export const RESUME_AGAIN = PAID_AGAIN.resume;
/** The same for the button that these actions have: on the person's own key it is called Keep drawing. */
export const againLine = (actions: readonly VolumeAction[]): string => (actions.some((a) => a.action === "resume" && a.label === OWN_KEY.keep) ? PAID_AGAIN.keep : RESUME_AGAIN);

/** A held key: a repeated Enter or Space keydown. The dialog swallows these so a held key never presses an action. */
export function isHeldActivation(e: { key: string; repeat: boolean }): boolean {
  return e.repeat && (e.key === "Enter" || e.key === " ");
}

/** The flight's easing out (the house ease) and back (the put-back ease), as in B10. */
export const EASE_OUT = "cubic-bezier(.2,.7,.2,1)";
export const EASE_BACK = "cubic-bezier(.4,0,.2,1)";

/** A box on the screen in px: left, top, width, height. */
export interface Rect {
  l: number;
  t: number;
  w: number;
  h: number;
}

const r3 = (n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return Number.isFinite(v) ? v : 0;
};

/**
 * The cover's flight (B10 `path()`), with transform-origin 0 0 on the cover. `from` puts the cover on the spine's slot,
 * scaled to the spine's height and turned away (rotateY -72deg); `mid` is 40 % of the way, 48 px higher, half turned.
 * Pick-up plays from, mid, none; put-back plays none, mid, from.
 */
export function flightPath(cover: Rect, slot: Rect): { from: string; mid: string } {
  const dx = slot.l - cover.l;
  const dy = slot.t - cover.t;
  const sc = cover.h > 0 ? slot.h / cover.h : 1;
  return {
    from: `translate(${r3(dx)}px, ${r3(dy)}px) scale(${r3(sc)}) perspective(900px) rotateY(-72deg)`,
    mid: `translate(${r3(dx * 0.4)}px, ${r3(dy * 0.4 - 48)}px) scale(${r3(0.55 + 0.45 * sc)}) perspective(900px) rotateY(-34deg)`,
  };
}

/** The reader on one page of the book's latest edition: /books/{id}/read?edition={edition}&page={n} (a test hook). */
export function readHref(book: ShelfBook, page: number): string {
  return `/books/${book.id}/read?edition=${book.latest_edition?.id ?? ""}&page=${page}`;
}

export interface VolumeAction {
  label: string;
  /** One primary per volume: the orange button. "quiet": what nobody came for. */
  kind: "primary" | "secondary" | "quiet";
  /** A real link. */
  href?: string;
  /** Not a link: "resume" calls resumeEdition, then opens the book page; "unsave" takes a saved volume off the shelf. */
  action?: "resume" | "unsave";
}

/**
 * The React key of an action: its place and whether it is a link or a button, never its label. When a poll changes the
 * volume (a drawing book finishes), the buttons update in place and the focused one keeps focus.
 */
export function actionKey(a: VolumeAction, i: number): string {
  return `${i}:${a.href ? "link" : "button"}`;
}

const drawn = (book: ShelfBook) => book.latest_edition?.pages_accepted ?? 0;
/** Page 1 itself is drawn: only the shelf's reading of a running edition's pages says so (four pages draw at once). */
const pageOneReady = (book: ShelfBook) => book.latest_edition?.page_one_ready === true;

/**
 * The saved place the shelf may offer: a whole page from 2 to the edition's page total (the book page's rule, minus its check
 * that the page is drawn: a finished volume has drawn its pages). Anything else is no place.
 */
function savedPlace(book: ShelfBook, saved: number | null | undefined): number | null {
  const total = book.latest_edition?.page_total ?? 0;
  if (saved === null || saved === undefined || !Number.isInteger(saved) || saved < 2 || saved > total) return null;
  return saved;
}

/** A volume with pages to read: from `savedPage` when that is a place in it, and then also from page 1 again. */
function readActions(book: ShelfBook, savedPage?: number | null): VolumeAction[] {
  const page: VolumeAction = { label: "Book page", kind: "secondary", href: `/books/${book.id}` };
  const place = savedPlace(book, savedPage);
  if (place === null) return [{ label: "Read", kind: "primary", href: readHref(book, 1) }, page];
  return [{ label: readButton(place).label, kind: "primary", href: readHref(book, place) }, { label: "Start from page 1", kind: "secondary", href: readHref(book, 1) }, page];
}

/**
 * What the picked-up volume offers, the primary first (B7). "Put back" is
 * not in the list: the dialog always adds it. "Read page 1" only when page 1 itself is drawn. "Read the drawn pages" opens
 * page 1 only when page 1 is known to be drawn; the shelf does not read a stopped edition's pages, so it cannot know the
 * first drawn one, and otherwise the link goes to the book page. A finished volume reads from `savedPage` (this browser's
 * saved place, read by the dialog on the client) when that is a page from 2 to the page total, as "Continue from page N"
 * with "Start from page 1" beside it; with no saved place, or one that is out of range, it reads from page 1. A saved manga of somebody
 * else reads the same way as soon as its first page is there, whatever its maker does with the rest, and can go off the shelf again.
 */
export function volumeActions(book: ShelfBook, savedPage?: number | null, key: KeyHere = NO_KEY_HERE): VolumeAction[] {
  const page = `/books/${book.id}`;
  const on = goesOn(book, key);
  switch (spineState(book)) {
    case "saved":
      return [...(pageOneWanted(book) ? readActions(book, savedPage) : [{ label: "Book page", kind: "primary" as const, href: page }]), { label: SAVED_ROW.remove, kind: "quiet", action: "unsave" }];
    case "finished":
      return readActions(book, savedPage);
    case "drawing":
      if (waitsInLine(book) && !pageOneReady(book)) return [{ label: "Book page", kind: "primary", href: page }];
      return [
        { label: "See progress", kind: "primary", href: page },
        ...(pageOneReady(book) ? [{ label: "Read page 1", kind: "secondary" as const, href: readHref(book, 1) }] : []),
      ];
    case "stopped":
      // the server would refuse it: no Resume. The book page says why, and has the drawn pages
      if (!on || book.latest_edition?.go_on?.can_start === false) {
        return [
          { label: "Book page", kind: "primary", href: page },
          ...(drawn(book) > 0 && pageOneReady(book) ? [{ label: "Read the drawn pages", kind: "secondary" as const, href: readHref(book, 1) }] : []),
        ];
      }
      return [
        { label: on.who?.lane === "own_key" ? OWN_KEY.keep : "Resume drawing", kind: "primary", action: "resume" },
        ...(drawn(book) > 0 ? [{ label: "Read the drawn pages", kind: "secondary" as const, href: pageOneReady(book) ? readHref(book, 1) : page }] : []),
      ];
    case "unreadable":
      return [{ label: "Choose another PDF", kind: "primary", href: "/upload" }];
    case "not-drawn":
      if (book.status === "uploaded" || book.status === "parsing") return [{ label: "Book page", kind: "primary", href: page }];
      if (book.latest_edition?.status === "awaiting_plan_review") return [{ label: "Review the plan", kind: "primary", href: page }];
      return [{ label: "Start drawing", kind: "primary", href: page }];
  }
}

/**
 * What a picked-up volume offers a person who may only read it (a public book that is not theirs): Read, or Continue from page N
 * with this browser's saved place, and Book page. Nothing that draws, resumes or retries, and no word about why a run stopped.
 * Read only when a page can be read now: a finished book, or a drawing one whose page 1 is drawn. Otherwise the book page alone.
 */
export function visitorActions(book: ShelfBook, savedPage?: number | null): VolumeAction[] {
  const page = `/books/${book.id}`;
  const state = spineState(book);
  const readable = state === "finished" ? drawn(book) > 0 : state === "drawing" && pageOneReady(book);
  if (!readable) return [{ label: "Book page", kind: "primary", href: page }];
  const place = savedPlace(book, savedPage);
  return [
    place !== null ? { label: readButton(place).label, kind: "primary", href: readHref(book, place) } : { label: "Read", kind: "primary", href: readHref(book, 1) },
    { label: "Book page", kind: "secondary", href: page },
  ];
}

/** The actions of a volume for the person who is looking at it: the maker's, a reader's, or those of what a reader saved. */
export function actionsFor(book: ShelfBook, savedPage?: number | null, key: KeyHere = NO_KEY_HERE): VolumeAction[] {
  return bookView(book) === "maker" || spineState(book) === "saved" ? volumeActions(book, savedPage, key) : visitorActions(book, savedPage);
}

const countLine = (a: number, t: number) => (t > 0 ? `${a} of ${t} pages drawn.` : "No pages drawn yet.");

/**
 * Why a provider stopped the drawing, as a sentence: the frame's words for a used-up plan, and a refused key. Any other code
 * gets the neutral words: the cause may not be MiniMax. A free manga stopped for a reason of the free pages: nothing about our account; one on the
 * person's own key for a reason of theirs, in the book page's words.
 */
function providerSentence(code: string | null | undefined): string {
  if (code?.startsWith("FREE_")) return code === "FREE_PAGES_OUT" ? ranOutAfter(0) : code === "FREE_DAY_CAP" ? FREE_DAY_ENDED : FREE_NOT_WORKING.title;
  if (code?.startsWith("OWN_KEY_")) return OWN_KEY.stopped(code as OwnKeyStop, 0, 0).title;
  switch (code) {
    case "PROVIDER_LIMIT":
      return "The MiniMax plan ran out.";
    case "PROVIDER_AUTH":
      return "MiniMax refused the key.";
    default:
      return "Drawing stopped.";
  }
}

/** Why a free manga may not go on, in the book page's words and in one line, with the time it ends. */
function blockLine(b: FreeBlock, now: number, limit: number | null = null): string {
  const words = freeBlockWords(b, { limit, when: blockEnds(b, now) });
  return [words.title, ...words.more].join(" ");
}

/**
 * Why a volume stopped, and for a free manga that waits for the day's shared pages when they come back. That is said only until then: the shelf's
 * answer may be from before the day ended.
 */
function stoppedWhy(e: NonNullable<ShelfBook["latest_edition"]>, now: number): string {
  const block = goOnBlock({ kind: "again", goOn: e.go_on, refused: null });
  const day = block?.code === "FREE_DAY_BUDGET" && !dayOver(block.resetsAt, now) ? blockLine(block, now) : null;
  const why = e.status === "cancelled" ? "You stopped drawing." : e.provider_stop ? providerSentence(e.provider_stop.code) : "Drawing stopped with an error.";
  if (!day) return why;
  // the same day's budget stopped it: one sentence says both
  return e.status !== "cancelled" && e.provider_stop?.code === "FREE_DAY_CAP" ? day : `${why} ${day}`;
}

/** Who made a saved volume, how much of it there is to read, and where it is from. */
function savedLine(book: ShelfBook, a: number, t: number): string {
  const pages = t > 0 && a > 0 ? (a < t ? `${a} of ${t} pages drawn` : plural(t, "page")) : "";
  const made = [book.owner_handle ? `Made by @${book.owner_handle}` : "", pages].filter(Boolean).join(" · ");
  return `${made ? `${made}. ` : ""}${SAVED_ROW.title}.`;
}

/**
 * The line under the title of the picked-up volume (B7). Empty for a finished volume with every page drawn. A reader of someone
 * else's book gets what can be read, never a stop reason, a plan or a provider: its stopped and not-drawn lines are theirs. Why a PDF
 * could not be read is in the line for whoever the server tells (`failedReason`). `now`: for the time of day that a line can name.
 */
export function volumeLine(book: ShelfBook, now: number = Date.now()): string {
  const e = book.latest_edition;
  const a = e?.pages_accepted ?? 0;
  const t = e?.page_total ?? 0;
  // in line: where it stands (also while making is closed, for the person whose manga it is), then the count only if there is one
  if (waitsInLine(book)) return `${e?.queue ? queueLine(e.queue) : `${IN_LINE}.`}${t > 0 ? ` ${countLine(a, t)}` : ""}`;
  if (bookView(book) !== "maker") {
    switch (spineState(book)) {
      case "stopped":
        return a > 0 ? VISITOR.pagesToRead(a) : VISITOR.nothingToRead;
      case "not-drawn":
        return "Not drawn yet.";
    }
  }
  switch (spineState(book)) {
    case "saved":
      return savedLine(book, a, t);
    case "finished":
      return finishedShort(book) ? `${a} of ${t} pages drawn. ${t - a} could not be drawn.` : "";
    case "drawing":
      if (gettingReady(book)) {
        // what it is doing (as the book page says it), then the count only if there is one: never "0 of 0"
        const stage = e!.status === "drawing" ? "Getting ready to draw" : stageLine(e!.status, [], t);
        return t > 0 ? `${stage}. ${countLine(a, t)}` : `${stage}.`;
      }
      return pageOneReady(book) ? `${a} of ${t} pages drawn. Page 1 is ready.` : `${a} of ${t} pages drawn.`;
    case "stopped":
      return `${stoppedWhy(e!, now)} ${countLine(a, t)}`;
    case "unreadable":
      // the server's reason, and for a PDF with no text the next step
      return withNextStep(failedReason(book.error));
    case "not-drawn":
      if (book.status === "uploaded" || book.status === "parsing") return "Reading the PDF. No pages drawn yet.";
      if (e?.status === "awaiting_plan_review") return "The plan is ready to review. No pages drawn yet.";
      return "Added. No pages drawn yet.";
  }
}

/**
 * The cover's colour: the spine colour, never orange (orange is kept for the one primary button; design round 3's note on
 * the book page). A drawing volume's cover is sun (its spine is paper,
 * inked in sun; B7 frame), one not drawn yet is white with pencil lettering, one that could not be read is cream.
 */
export function coverColour(book: ShelfBook): SpineColour | "blank" {
  switch (spineState(book)) {
    case "saved":
    case "finished":
    case "stopped":
      return spineColour(book.id);
    case "drawing":
      return "sun";
    case "unreadable":
      return "cream";
    case "not-drawn":
      return "blank";
  }
}

/**
 * Resume drawing: resumeEdition, then the book page. Returns null when it went, or the words for a Notice when it did not
 * (the dialog stays): a refusal keeps the server's sentence (one about the free pages in the book page's words, with the time it ends;
 * `limit` is the account's free pages, when known); no clear answer (no server, a time-out, a server error) may still have
 * resumed the run, so it says only that we could not confirm it. It starts a paid run: never press it while checking.
 */
export async function resumeAndOpen(
  book: ShelfBook,
  deps: { resume: (editionId: string) => Promise<unknown>; go: (href: string) => void; limit?: number | null; now?: number; lane?: Lane },
): Promise<string | null> {
  const editionId = book.latest_edition?.id;
  if (!editionId) return actionErrorText("resume", "", null);
  try {
    await deps.resume(editionId);
  } catch (e) {
    const now = deps.now ?? Date.now();
    const free = freeRefusal(e, "resume", "", now, deps.lane);
    if (free) return blockLine(free.block, now, deps.limit);
    const failure = classifyFailure(e);
    return failure.kind === "refused" ? resumeRefusedText(failure, e) : RESUME_UNSURE;
  }
  deps.go(`/books/${book.id}`);
  return null;
}
