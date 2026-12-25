import { isActive, type EditionDetail, type EditionSummary, type LibraryBook } from "@/lib/api";
import { IN_LINE, VISITOR } from "@/lib/words";

/**
 * The shelf's own view of an edition: the API summary, plus what the shelf reads from a running edition's page list
 * (ShelfScreen.load). Frontend only: the API type does not change.
 */
export type ShelfEdition = EditionSummary & {
  /** Page 1 itself is drawn. Known only while the edition runs (the shelf reads its pages); undefined otherwise. */
  page_one_ready?: boolean;
  /** Whose key draws it, and its place in the line of free manga: from the running edition itself, for whoever may edit the book. */
  lane?: EditionDetail["lane"];
  pair?: EditionDetail["pair"];
  queue?: EditionDetail["queue"];
};

/** A book on the shelf, with the shelf's view of its latest edition. A LibraryBook is one (the extra field is optional). */
export type ShelfBook = Omit<LibraryBook, "latest_edition"> & { latest_edition: ShelfEdition | null };

/** What a spine on the stand shows. "saved": somebody else's manga that the person keeps; how far its maker is with it is not the point there. */
export type SpineState = "saved" | "finished" | "drawing" | "stopped" | "unreadable" | "not-drawn";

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
  if (book.saved && !book.mine) return "saved";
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

/**
 * What the shelf shows of a book: the shelf's own answer, and for an edition that still runs what the edition itself says now (`detail`; null: it
 * did not answer), so the spine inks up with the pages drawn so far. `member`: the person looking has free pages. Their own manga that waits
 * is in line even when only the shelf's answer is there; its place in the line is then not known.
 */
export function liveBook(b: LibraryBook, detail: EditionDetail | null, member: boolean): ShelfBook {
  const e = b.latest_edition;
  if (!e || !isActive(e.status)) return b;
  if (!detail) return member && b.mine ? { ...b, latest_edition: { ...e, lane: "free" } } : b;
  return {
    ...b,
    latest_edition: {
      ...e,
      status: detail.status,
      page_total: detail.page_total || detail.pages.length,
      pages_accepted: detail.pages.filter((p) => p.status === "accepted").length,
      // four pages draw at once, so pages 2 to 4 often finish before page 1: say page 1 is ready only when it is
      page_one_ready: detail.pages.some((p) => p.page_number === 1 && p.status === "accepted"),
      lane: detail.lane,
      pair: detail.pair,
      queue: detail.queue,
      // it may have stopped since the shelf's answer: why, and whether it may go on
      provider_stop: detail.provider_stop,
      go_on: detail.go_on,
      go_on_lanes: detail.go_on_lanes,
    },
  };
}

/** A free manga that waits for its turn (or was cut when making closed, and keeps its place), and one on the person's own key that has a place in the line. The
 * site owner's own is not in this line. */
export function waitsInLine(book: ShelfBook): boolean {
  const e = book.latest_edition;
  return spineState(book) === "drawing" && ((e?.lane === "free" && (!!e.queue || e.status === "queued")) || (e?.lane === "own_key" && !!e.queue));
}

/** It stopped because the tab that draws it with the person's own key was closed: nothing went wrong, so the word is another one (the book page's badge). */
export const stoppedWord = (book: ShelfBook): string => (book.latest_edition?.status === "failed" && book.latest_edition.provider_stop?.code === "OWN_KEY_AWAY" ? "Paused" : "Stopped");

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
export function spineWord(book: ShelfBook): string {
  const edition = book.latest_edition;
  switch (spineState(book)) {
    case "saved":
      return book.owner_handle ? `Saved · made by @${book.owner_handle}` : "Saved";
    case "finished":
      // a book finished with pages missing says how many were drawn of the planned total
      if (finishedShort(book)) return `Finished · ${edition!.pages_accepted} of ${edition!.page_total} pages`;
      return `Finished · ${edition!.page_total} ${edition!.page_total === 1 ? "page" : "pages"}`;
    case "drawing":
      if (waitsInLine(book)) return IN_LINE;
      if (gettingReady(book)) return "Getting ready to draw";
      return `Drawing now · ${edition!.pages_accepted} of ${edition!.page_total}`;
    case "stopped":
      // stopped before any page was planned: no count to give
      if (!(edition!.page_total > 0)) return stoppedWord(book);
      return `${stoppedWord(book)} · ${edition!.pages_accepted} of ${edition!.page_total}`;
    case "unreadable":
      return "Couldn’t read the PDF";
    case "not-drawn":
      if (book.status === "uploaded" || book.status === "parsing") return "Reading the PDF";
      // the plan is the maker's to review: anyone else sees a book that is not drawn yet (VisitorBook treats review as "before")
      if (edition?.status === "awaiting_plan_review" && book.can_make) return "Plan ready to review";
      return "Not drawn yet";
  }
}

/**
 * The author as it is shown: what is in brackets, `(…)` or `[…]`, is dropped, and so is a bracket that never closes with all
 * that follows it ("Hans Christian Andersen (Project Gutenberg #1597)" is "Hans Christian Andersen"). Trimmed.
 */
export function authorLine(author: string): string {
  return author
    .replace(/\([^()]*\)|\[[^\[\]]*\]/g, " ")
    .replace(/[(\[][\s\S]*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The surname on the spine: the last word of the author line, in capitals ("ANDERSEN"). Empty when none is left. */
export function surname(author: string): string {
  const words = authorLine(author).split(/\s+/).filter(Boolean);
  return words.length ? words[words.length - 1].toLocaleUpperCase("en") : "";
}

export function spineLabel(book: ShelfBook): string {
  // the author as the spine shows it (no bracket): a screen reader hears what a sighted reader sees
  const author = authorLine(book.author ?? "");
  const who = author ? `${book.title}, ${author}` : book.title;
  // a private book says so: the padlock on the spine is a picture, the name is what a screen reader hears
  return `${who}. ${spineWord(book)}. ${book.visibility === "private" ? `${VISITOR.privateWord} ` : ""}Press Enter to pick up.`;
}

/**
 * Whether the spine should fetch page 1 for its page band: a saved, finished, drawing or stopped book with a page drawn, unless
 * the shelf knows page 1 is not drawn yet (four pages draw at once, so pages 2 to 4 often come first).
 */
export function pageOneWanted(book: ShelfBook): boolean {
  const state = spineState(book);
  const edition = book.latest_edition;
  if (!edition || state === "unreadable" || state === "not-drawn") return false;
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

/** Spine width in px. Saved, finished, drawing and stopped spines grow with the planned page total. */
export function spineWidth(book: LibraryBook, phone: boolean): number {
  let desktop: number;
  const state = spineState(book);
  switch (state) {
    case "saved":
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
  if (!phone) return desktop;
  // a saved spine has a third column, for the maker's name
  return state === "saved" ? Math.max(74, Math.round(desktop * 0.74)) : Math.max(44, Math.round(desktop * 0.65));
}

/** Title size on the hero card (px). */
export function heroTitleSize(title: string, phone: boolean): number {
  const long = title.length > 24;
  if (phone) return long ? 24 : 30;
  return long ? 52 : 72;
}

/** How much of a spine's title box is free: whole title columns across, and characters down one column. */
export type SpineTitleRoom = { columns: number; perColumn: number };

/**
 * The average advance of one character of a title word in the display font (Dela Gothic One), as a share of the font size,
 * letter spacing (0.005em) included. Measured in Chrome on the fixture shelf (the stack in scripts/look/README.md): the width of
 * 310 common English words and title words set in the spine's own title style, each over its own character count. Lowercase
 * words gave a mean of 0.67 em, capitalised ones 0.73 em (a capital is 0.92 em, a lowercase letter 0.68 em, a space only 0.21 em),
 * and a word with the "…" 0.70 em. 0.72 is the capitalised mean: it also holds for the long words that fill a column, and each
 * space between words counts as a whole character, which leaves a little room over. (A mean taken over whole titles, spaces
 * included, is 0.62 em: too small, it let "Frankenstein…" run 3 px past its box.) A capital after the first letter of a word,
 * the widest letters and the "…" count a little more than one character, see wordLength.
 */
const TITLE_ADVANCE_EM = 0.72;
const CAPITAL_LENGTH = 1.3;
const ELLIPSIS_LENGTH = 1.15;

/** The few widest letters (1.10 em for M, W and m, 0.89 em for w) take more than a capital does. */
const WIDE_LETTER: Readonly<Record<string, number>> = { M: 1.55, W: 1.55, m: 1.55, w: 1.25 };

/**
 * How many characters of an average word a word takes: a capital after the first letter, the widest letters and the "…" are
 * wider than an average letter (an all-capitals title would otherwise run into a second column the count did not make room for).
 */
function wordLength(word: string): number {
  let length = 0;
  let index = 0;
  for (const ch of word) {
    if (ch === "…") length += ELLIPSIS_LENGTH;
    else if (WIDE_LETTER[ch]) length += WIDE_LETTER[ch];
    else if (index > 0 && ch !== ch.toLocaleLowerCase("en")) length += CAPITAL_LENGTH;
    else length += 1;
    index++;
  }
  return length;
}

/**
 * The spine's measures (volume.module.css, stand.module.css), desktop then phone: the title font size, the spine height, the
 * heights of the bands above the title (logo, then page 1: not drawn yet has none) and of the foot, the title box's vertical
 * padding (8 + 8) and its sideways padding (2 + 2) with the spine's own border (3 + 3), and the author column with its gap (the
 * maker's column on a saved spine is the same type).
 */
const SPINE_MEASURES = {
  desktop: { font: 16, height: 270, markBand: 30, pageBand: 34, foot: 64 },
  phone: { font: 14, height: 226, markBand: 26, pageBand: 30, foot: 58 },
} as const;
const TITLE_BOX_PADDING_Y = 16;
const TITLE_BOX_PADDING_X = 4 + 6;
const AUTHOR_COLUMN = 20;
const HANDLE_COLUMN = 20;
const AUTHOR_HIDDEN_BELOW = 35;
const TITLE_LINE_HEIGHT = 1.1;

/** Who made it, for the spine of a saved one: nobody else's spine names its maker. */
const makerOf = (book: LibraryBook): string => (spineState(book) === "saved" ? (book.owner_handle ?? "") : "");

/** What a spine has across for the title and the author: less its border, the box's padding and the maker's column when it stands there. */
const acrossFor = (book: LibraryBook, phone: boolean, withMaker: boolean) => spineWidth(book, phone) - TITLE_BOX_PADDING_X - (withMaker ? HANDLE_COLUMN : 0);

/**
 * The room a spine gives its title: columns from the spine's width (less the border, the box's padding and, when there is an
 * author, the 20 px author column, which hides itself when the box is under 35 px), over the title's line height; characters
 * per column from the height of the title box over the average advance of the display font. `size` is the title's type size in px
 * (the spine's own when not given). `withMaker`: the maker's column takes its 20 px too; on a saved spine unless said otherwise.
 */
export function spineTitleRoom(book: LibraryBook, phone: boolean, withAuthor: boolean, size?: number, withMaker = !!makerOf(book)): SpineTitleRoom {
  const m = phone ? SPINE_MEASURES.phone : SPINE_MEASURES.desktop;
  // the type size the room is for: the spine's own, or a smaller one (spineTitleFit steps down to the floor)
  const font = size ?? m.font;
  const across = acrossFor(book, phone, withMaker);
  const authorRoom = withAuthor && across >= AUTHOR_HIDDEN_BELOW ? AUTHOR_COLUMN : 0;
  const columns = Math.max(1, Math.floor((across - authorRoom) / (font * TITLE_LINE_HEIGHT)));
  const pageBand = spineState(book) === "not-drawn" ? 0 : m.pageBand;
  const down = m.height - 2 * 3 - m.markBand - pageBand - m.foot - TITLE_BOX_PADDING_Y;
  const perColumn = Math.max(1, Math.floor(down / (font * TITLE_ADVANCE_EM)));
  return { columns, perColumn };
}

/** How many columns of `perColumn` characters these words take, placed greedily; more than there can be when a word is longer than a column. */
function columnsFor(words: string[], perColumn: number): number {
  let used = 0;
  let columns = 0;
  for (const word of words) {
    const length = wordLength(word);
    if (length > perColumn) return Infinity;
    if (columns > 0 && used + 1 + length <= perColumn) {
      used += 1 + length;
    } else {
      columns++;
      used = length;
    }
  }
  return columns;
}

const fits = (words: string[], room: SpineTitleRoom): boolean => columnsFor(words, room.perColumn) <= room.columns;

/** A word may end after this many of its letters: with fewer it says nothing. */
const LEAST_LETTERS = 3;
/** The words whose width TITLE_ADVANCE_EM knows. Another script, or a picture, is wider: a piece of it could run over the edge. */
const MEASURED_WORD = /^[\p{Script=Latin}\p{M}\p{N}\p{P}]+$/u;

/**
 * The title with its last word cut: `whole` words at least, then as much of the next one as fits, and "…". The piece ends on a letter (never
 * between a letter and its accent, nor on an apostrophe) and has LEAST_LETTERS of them. null when there is no such piece.
 */
function cutInAWord(words: string[], whole: number, room: SpineTitleRoom): string | null {
  for (let before = words.length - 1; before >= Math.max(1, whole); before--) {
    if (!MEASURED_WORD.test(words[before])) continue;
    const letters = words[before].match(/\P{M}\p{M}*/gu) ?? [];
    for (let n = letters.length - 1; n >= LEAST_LETTERS; n--) {
      const piece = letters.slice(0, n).join("").replace(/\p{P}+$/u, "");
      if ((piece.match(/[\p{L}\p{N}]/gu) ?? []).length < LEAST_LETTERS) break;
      const shown = [...words.slice(0, before), `${piece}…`];
      if (fits(shown, room)) return shown.join(" ");
    }
  }
  return null;
}

/**
 * The title as a spine can show it: whole words in the spine's columns, so the title is returned unchanged when it fits. When it
 * does not, it keeps the words that fit and ends in "…" joined to the last of them (never a lone "…"). Where that would leave a column
 * empty, because the next word is longer than a column, that word is cut instead ("The Swineh…", not "The…": cutInAWord).
 * A first word longer than a column is cut to one character fewer than the column, plus "…".
 */
export function fitSpineTitle(title: string, room: SpineTitleRoom): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  if (fits(words, room)) return words.join(" ");
  const upTo = (keep: number) => [...words.slice(0, keep - 1), `${words[keep - 1]}…`];
  let keep = words.length - 1;
  while (keep > 0 && !fits(upTo(keep), room)) keep--;
  if (keep > 0 && columnsFor(upTo(keep), room.perColumn) === room.columns) return upTo(keep).join(" ");
  const cut = cutInAWord(words, keep, room);
  if (cut) return cut;
  if (keep > 0) return upTo(keep).join(" ");
  // a first word longer than a column: as many of its letters as leave one character for the "…"
  let kept = "";
  for (const ch of words[0]) {
    if (wordLength(kept + ch) > room.perColumn - 1) break;
    kept += ch;
  }
  return `${kept}…`;
}

/** The smallest a spine title is ever set (px). Under it the lettering would be too small to read. */
export const SPINE_TITLE_FLOOR = 14;

/**
 * The spine's title as it is set: the text and its type size in px. A thin spine steps the size down before it cuts: the title is
 * set whole at the full size when it fits; otherwise whole at the largest whole-pixel size down to SPINE_TITLE_FLOOR (14 px) at
 * which all of it fits; otherwise at 14 px, cut and ending in "…" (fitSpineTitle). The full size is 16 px, and 14 px
 * on a phone, where it is already the floor. The button's name keeps the whole title whatever the lettering shows.
 */
export function spineTitleFit(book: LibraryBook, phone: boolean, withAuthor: boolean, withMaker = !!makerOf(book)): { text: string; size: number } {
  const full = (phone ? SPINE_MEASURES.phone : SPINE_MEASURES.desktop).font;
  const words = book.title.trim().split(/\s+/).filter(Boolean);
  for (let size = full; size > SPINE_TITLE_FLOOR; size--) {
    if (fits(words, spineTitleRoom(book, phone, withAuthor, size, withMaker))) return { text: words.join(" "), size };
  }
  const size = Math.min(full, SPINE_TITLE_FLOOR);
  return { text: fitSpineTitle(book.title, spineTitleRoom(book, phone, withAuthor, size, withMaker)), size };
}

/** What stands on a spine under its picture: the title as it is set, and the names beside it ("" when there is no room for one). */
export type SpineLettering = { title: { text: string; size: number }; author: string; maker: string };

/**
 * The title comes first: a thin volume is told from the next one by it. A name stands beside it only when it costs the title no letter (a smaller
 * size, down to SPINE_TITLE_FLOOR, is no loss). The author goes first, then on a saved spine the maker, and only then the title is cut. The
 * tip, the button's name and the picked-up volume have them all.
 */
export function spineLettering(book: LibraryBook, phone: boolean): SpineLettering {
  const maker = makerOf(book);
  const author = acrossFor(book, phone, !!maker) >= AUTHOR_HIDDEN_BELOW ? surname(book.author ?? "") : "";
  const alone = spineTitleFit(book, phone, false, false);
  for (const names of [{ author, maker }, { author: "", maker }]) {
    const title = spineTitleFit(book, phone, !!names.author, !!names.maker);
    if (title.text === alone.text) return { title, ...names };
  }
  return { title: alone, author: "", maker: "" };
}
