"use client";

import Link from "next/link";
import type { CSSProperties, FocusEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFirstPage } from "@/components/CoverArt";
import { fetchAhead } from "@/lib/fetchAhead";
import { useMedia } from "@/lib/hooks";
import { Badge, BookmarkIcon, CheckIcon, ClockIcon, CloseIcon, LockIcon, NotDrawnIcon, PauseIcon, PencilIcon, UploadIcon, cx } from "@/components/ui";
import { authorLine, surname, finishedShort, inkedFraction, pageOneKey, pageOneWanted, showsAuthor, spineColour, spineLabel, spineState, spineTitleFit, spineWidth, spineWord, waitsInLine, type ShelfBook, type SpineState } from "./spine";
import styles from "./volume.module.css";

// the author helpers live in spine.ts (spineLabel needs them, and spine.ts cannot import this file); the pages import them from here
export { authorLine, surname };

/** The roving-stop id of the Add a book slot (book ids are 24 hex characters, so it never clashes). */
export const ADD_STOP = "add";

const TIP_ICON = { saved: BookmarkIcon, finished: CheckIcon, drawing: PencilIcon, stopped: PauseIcon, unreadable: CloseIcon, "not-drawn": NotDrawnIcon } as const;

const whole = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

const NOT_DRAWN_FOOT = { count: 0, word: "pages" } as const;

/** The foot of the spine: the Anton count and the word under it. The unreadable spine has none. */
function footOf(book: ShelfBook, state: SpineState): { count: number; word: string } | null {
  const e = book.latest_edition;
  // finished with pages missing: the drawn count of the planned total, like a drawing or stopped spine
  if (finishedShort(book)) return { count: whole(e?.pages_accepted), word: `of ${whole(e?.page_total)}` };
  switch (state) {
    case "saved":
      // what there is to read: all of it, or so many of the planned total
      if (whole(e?.pages_accepted) < whole(e?.page_total)) return { count: whole(e?.pages_accepted), word: `of ${whole(e?.page_total)}` };
    // falls through
    case "finished": {
      const total = whole(e?.page_total);
      return { count: total, word: total === 1 ? "page" : "pages" };
    }
    case "drawing":
    case "stopped":
      // no pages planned yet (getting ready to draw): the not-drawn foot, never "0 of 0"
      if (!(whole(e?.page_total) > 0)) return NOT_DRAWN_FOOT;
      return { count: whole(e?.pages_accepted), word: `of ${whole(e?.page_total)}` };
    case "not-drawn":
      return NOT_DRAWN_FOOT;
    default:
      return null;
  }
}

/** The spine's colour family: a saved, finished or stopped book has its own colour, a drawing one is paper, a book not drawn yet is white. */
function paletteOf(book: ShelfBook, state: SpineState): string {
  if (state === "saved" || state === "finished" || state === "stopped") return spineColour(book.id);
  if (state === "drawing") return "paper";
  if (state === "not-drawn") return "blank";
  return "torn";
}

/** Page 1 as an image URL for the page band (an <img> keeps the page's ids to itself; nothing in it runs). */
function usePageOneUrl(svg: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!svg || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
    const made = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    setUrl(made);
    return () => {
      URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [svg]);
  return url;
}

/** The lift of a pointed-at or focused volume, which starts after the tip is measured: up 12 px, and its tilt moves the tip about 14 px left. */
const LIFT_UP = 12;
const LIFT_LEFT = 14;

type Sides = { left: number; right: number };

/**
 * How far (px) the tip moves sideways from where it stands, centred over its spine. It stays inside the stand, clear of the border
 * and the upright. Where it would cross the lamp it goes beside it instead, to the side its spine is on (the other one when
 * that side has no room).
 */
export function tipShift(tip: Sides & { top: number }, stand: Sides, lamp: (Sides & { bottom: number }) | null, spineCentre: number): number {
  const min = stand.left + 34; // on the left also the lift's tilt
  const max = stand.right - 20;
  const inside = tip.left < min ? min - tip.left : tip.right > max ? max - tip.right : 0;
  if (!lamp || tip.top - LIFT_UP >= lamp.bottom) return inside;
  const before = lamp.left - 4 - tip.right;
  const after = lamp.right + 4 + LIFT_LEFT - tip.left;
  if (inside <= before || inside >= after) return inside;
  const fitsBefore = tip.left + before >= min;
  const fitsAfter = tip.right + after <= max;
  const spineIsBefore = spineCentre <= (lamp.left + lamp.right) / 2 + 1; // a spine right under the lamp goes before it
  if (fitsBefore && (spineIsBefore || !fitsAfter)) return before;
  return fitsAfter ? after : inside;
}

/** A spine under the pointer is already lifted and was measured before the lift: measured again (a click focuses it), its tip would hop. */
export const measuresOnFocus = (spine: Pick<Element, "matches">): boolean => !spine.matches(":hover");

/**
 * Keeps the tip word inside the stand and clear of the lamp (tipShift): a tip is wider than a thin spine, so over the first
 * or last volume of a line it would hang past the stand's edge (and off a phone screen), and on the top line it would stand
 * over the lamp. Measured when the volume is pointed at, or focused without the pointer (measuresOnFocus).
 */
function useTipInside() {
  const tipRef = useRef<HTMLSpanElement>(null);
  const keepIn = useCallback(() => {
    const tip = tipRef.current;
    const stand = tip?.closest("[data-stand]");
    const spine = tip?.parentElement;
    if (!tip || !stand || !spine) return;
    tip.style.removeProperty("--tip-shift");
    const lamp = stand.querySelector("[data-lamp]")?.getBoundingClientRect() ?? null;
    // where the spine stands in the row, not where the lift has tilted it to, so hover and focus agree
    const spineCentre = (spine.offsetParent?.getBoundingClientRect().left ?? 0) + spine.offsetLeft + spine.offsetWidth / 2;
    const shift = tipShift(tip.getBoundingClientRect(), stand.getBoundingClientRect(), lamp, spineCentre);
    if (shift) tip.style.setProperty("--tip-shift", `${Math.round(shift)}px`);
  }, []);
  const keepInOnFocus = useCallback(
    (e: FocusEvent<Element>) => {
      if (measuresOnFocus(e.currentTarget)) keepIn();
    },
    [keepIn],
  );
  return { tipRef, keepIn, keepInOnFocus };
}

/**
 * The logo mark on a spine, in fixed colours: an ink tile on a light spine, a cream tile on the ink spine. The colours come
 * from --mk-tile and --mk-panel on an ancestor (a volume, or the picked-up cover); className sets another size.
 */
export function SpineMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false" className={cx(styles.mark, className)}>
      <rect width="40" height="40" rx="6" className={styles.markTile} />
      <polygon points="5,5 21.5,5 18,19 5,19" className={styles.markFirst} />
      <polygon points="24.5,5 35,5 35,19 21,19" className={styles.markPanel} />
      <polygon points="5,22 35,22 35,35 5,35" className={styles.markPanel} />
      <path d="M9 26.5h12M9 30.5h18" className={styles.markRule} />
    </svg>
  );
}

/** The sky ribbon with a pause mark that sticks out above a stopped spine. */
function Ribbon() {
  return (
    <svg aria-hidden="true" focusable="false" data-ribbon="true" width="22" height="54" viewBox="0 0 22 54" className={styles.ribbon}>
      <path d="M2 1 L11 9 L20 1 V53 H2 Z" className={styles.ribbonCloth} />
      <path d="M8 15 V27 M14 15 V27" className={styles.ribbonMark} />
    </svg>
  );
}

export interface VolumeProps {
  book: ShelfBook;
  /** Pick the volume up. The element is the spine, for the flight of the cover. */
  onPick: (book: ShelfBook, spineEl: HTMLElement) => void;
  /** The shelf's roving tab index: 0 on one volume, -1 on the rest. */
  tabIndex?: number;
  /** Picked up: the volume is off the shelf, its slot stays (same width, empty). */
  out?: boolean;
}

/**
 * One book standing on the shelf (design notes shell-and-shelf.md B4). A button named by spineLabel(); the spine shows its state:
 * finished (its own colour), drawing (paper inked from the bottom, FWOOSH), stopped (the ribbon), couldn't read (torn, "?!"),
 * not drawn (white, dashed, pencil grey), saved from the feed (its own colour, with the maker's name and a bookmark). Hover and focus lift it and show the tip word. Width follows the page count; the phone
 * width comes from CSS (--w-phone), so nothing jumps on load.
 */
export function Volume({ book, onPick, tabIndex, out = false }: VolumeProps) {
  const state = spineState(book);
  const edition = book.latest_edition;
  // page 1 for the page band: asked again when page 1 is drawn or the edition moves on (a first try may find it not drawn)
  const { ref, svg } = useFirstPage<HTMLButtonElement>(edition?.id, pageOneWanted(book), pageOneKey(book));
  const pageOne = usePageOneUrl(svg);
  const palette = paletteOf(book, state);
  const foot = footOf(book, state);
  // the phone's spine is narrower and its type smaller (the CSS breakpoint of volume.module.css); the title is fitted to what it has
  const phone = useMedia("(max-width: 820px)");
  const author = showsAuthor(book, phone) ? surname(book.author ?? "") : "";
  const handle = state === "saved" ? book.owner_handle : null;
  // a thin spine sets it a little smaller (never under 14 px) before it cuts it. The size goes in a custom property that the stylesheet
  // reads from 821 px up only: a phone's first paint (before useMedia has answered) is the phone's own 14 px
  const title = spineTitleFit(book, phone, !!author);
  // it waits for its turn: the tip says so, and nothing says that it is being drawn
  const waits = waitsInLine(book);
  const Tip = waits ? ClockIcon : TIP_ICON[state];
  const { tipRef, keepIn, keepInOnFocus } = useTipInside();
  const style = {
    "--w": `${spineWidth(book, false)}px`,
    "--w-phone": `${spineWidth(book, true)}px`,
    ...(state === "drawing" ? { "--inked": Math.round(inkedFraction(book) * 10000) / 10000 } : {}),
  } as CSSProperties;

  return (
    <button
      ref={ref}
      type="button"
      className={cx(styles.vol, styles[palette])}
      data-vol={book.id}
      data-stop={book.id}
      data-colour={palette}
      data-out={out || undefined}
      aria-label={spineLabel(book)}
      aria-haspopup="dialog"
      tabIndex={tabIndex}
      style={style}
      onClick={(e) => onPick(book, e.currentTarget)}
      onPointerEnter={keepIn}
      onFocus={keepInOnFocus}
    >
      <span ref={tipRef} className={styles.tip} aria-hidden="true">
        <Badge icon={<Tip size={16} />}>{spineWord(book)}</Badge>
      </span>
      {state === "drawing" && !waits ? (
        <span aria-hidden="true" className={styles.fwoosh}>
          FWOOSH
        </span>
      ) : null}
      {state === "stopped" ? <Ribbon /> : null}
      {state === "unreadable" ? (
        <span className={cx(styles.body, styles.tornBody)} data-spine="">
          <span aria-hidden="true" className={styles.tornEdge} />
          <span aria-hidden="true" className={styles.tornFill} />
          <span className={styles.tornContent}>
            <span className={styles.huh}>?!</span>
            <span className={cx(styles.vt, styles.fileName)}>{book.title}</span>
          </span>
        </span>
      ) : (
        <span className={styles.body} data-spine="">
          {state === "drawing" ? (
            <>
              <span aria-hidden="true" className={styles.inkUp} />
              <span aria-hidden="true" className={styles.inkHatch} />
            </>
          ) : null}
          {state !== "not-drawn" ? <span aria-hidden="true" className={styles.wash} /> : null}
          <span className={styles.markBand}>
            <SpineMark />
          </span>
          {state !== "not-drawn" ? (
            <span className={styles.pageBand}>{pageOne ? <img src={pageOne} alt="" /> : null}</span>
          ) : null}
          <span className={cx(styles.titles, author && styles.withAuthor, handle && styles.withHandle)}>
            {/* the full title is in the button's name; the lettering shows what fits, in whole words */}
            <span className={cx(styles.vt, styles.title)} data-part="title" style={{ "--title-size": `${title.size}px` } as CSSProperties}>
              {title.text}
            </span>
            {author ? (
              <span className={cx(styles.vt, styles.author)} data-part="author">
                {author}
              </span>
            ) : null}
            {handle ? (
              <span className={cx(styles.vt, styles.handle)} data-part="handle">
                @{handle}
              </span>
            ) : null}
          </span>
          {foot ? (
            <span className={styles.foot}>
              {book.visibility === "private" ? <LockIcon size={14} className={styles.lock} aria-hidden="true" data-private="" /> : null}
              <span className={styles.count}>{foot.count}</span>
              <span className={styles.footWord}>{foot.word}</span>
              {state === "saved" ? <BookmarkIcon size={16} /> : null}
            </span>
          ) : null}
        </span>
      )}
    </button>
  );
}

/**
 * The "Add a book" slot at the end of the row (B4.8): a dashed empty spine that lifts and tips like a volume, and the
 * last stop of the arrow keys. A link to /upload, not a volume (Enter follows it).
 */
export function AddSlot({ tabIndex }: { tabIndex?: number }) {
  const { tipRef, keepIn, keepInOnFocus } = useTipInside();
  return (
    <Link
      href="/upload"
      prefetch={fetchAhead("/upload")}
      className={styles.vol}
      data-stop={ADD_STOP}
      tabIndex={tabIndex}
      aria-label="Add a book"
      style={{ "--w": "80px", "--w-phone": "60px" } as CSSProperties}
      onPointerEnter={keepIn}
      onFocus={keepInOnFocus}
    >
      <span ref={tipRef} className={styles.tip} aria-hidden="true">
        <Badge icon={<UploadIcon size={16} />}>Add a book</Badge>
      </span>
      <span className={cx(styles.body, styles.addBody)}>
        <span aria-hidden="true" className={styles.plus}>
          +
        </span>
        <span className={cx(styles.vt, styles.addWord)}>Add a book</span>
      </span>
    </Link>
  );
}
