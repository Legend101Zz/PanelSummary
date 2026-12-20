"use client";

import Link from "next/link";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFirstPage } from "@/components/CoverArt";
import { useMedia } from "@/lib/hooks";
import { Badge, CheckIcon, CloseIcon, LockIcon, NotDrawnIcon, PauseIcon, PencilIcon, UploadIcon, cx } from "@/components/ui";
import { finishedShort, inkedFraction, pageOneKey, fitSpineTitle, pageOneWanted, spineColour, spineLabel, spineState, spineTitleRoom, spineWidth, spineWord, type ShelfBook, type SpineState } from "./spine";
import styles from "./volume.module.css";

/** The roving-stop id of the Add a book slot (book ids are 24 hex characters, so it never clashes). */
export const ADD_STOP = "add";

const TIP_ICON = { finished: CheckIcon, drawing: PencilIcon, stopped: PauseIcon, unreadable: CloseIcon, "not-drawn": NotDrawnIcon } as const;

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

const whole = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

const NOT_DRAWN_FOOT = { count: 0, word: "pages" } as const;

/** The foot of the spine: the Anton count and the word under it. The unreadable spine has none. */
function footOf(book: ShelfBook, state: SpineState): { count: number; word: string } | null {
  const e = book.latest_edition;
  // finished with pages missing: the drawn count of the planned total, like a drawing or stopped spine
  if (finishedShort(book)) return { count: whole(e?.pages_accepted), word: `of ${whole(e?.page_total)}` };
  switch (state) {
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

/** The spine's colour family: a finished or stopped book has its own colour, a drawing one is paper, a book not drawn yet is white. */
function paletteOf(book: ShelfBook, state: SpineState): string {
  if (state === "finished" || state === "stopped") return spineColour(book.id);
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

/**
 * Keeps the tip word inside the stand: a tip is wider than a thin spine, so over the first or last volume of a line it
 * would hang past the stand's edge (and off a phone screen). Measured when the volume is pointed at or focused.
 */
function useTipInside() {
  const tipRef = useRef<HTMLSpanElement>(null);
  const keepIn = useCallback(() => {
    const tip = tipRef.current;
    const stand = tip?.closest("[data-stand]");
    if (!tip || !stand) return;
    tip.style.removeProperty("--tip-shift");
    const t = tip.getBoundingClientRect();
    const s = stand.getBoundingClientRect();
    // clear the border and the upright (18 px); on the left also the tilt of the lift, which moves the tip about 14 px left
    const left = s.left + 34;
    const right = s.right - 20;
    const shift = t.left < left ? left - t.left : t.right > right ? right - t.right : 0;
    if (shift) tip.style.setProperty("--tip-shift", `${Math.round(shift)}px`);
  }, []);
  return { tipRef, keepIn };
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
 * not drawn (white, dashed, pencil grey). Hover and focus lift it and show the tip word. Width follows the page count; the phone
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
  const author = surname(book.author ?? "");
  // the phone's spine is narrower and its type smaller (the CSS breakpoint of volume.module.css); the title is fitted to what it has
  const phone = useMedia("(max-width: 820px)");
  const title = fitSpineTitle(book.title, spineTitleRoom(book, phone, !!author));
  const Tip = TIP_ICON[state];
  const { tipRef, keepIn } = useTipInside();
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
      onFocus={keepIn}
    >
      <span ref={tipRef} className={styles.tip} aria-hidden="true">
        <Badge icon={<Tip size={16} />}>{spineWord(book)}</Badge>
      </span>
      {state === "drawing" ? (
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
          <span className={cx(styles.titles, author && styles.withAuthor)}>
            {/* the full title is in the button's name; the lettering shows what fits, in whole words */}
            <span className={cx(styles.vt, styles.title)} data-part="title">
              {title}
            </span>
            {author ? (
              <span className={cx(styles.vt, styles.author)} data-part="author">
                {author}
              </span>
            ) : null}
          </span>
          {foot ? (
            <span className={styles.foot}>
              {book.visibility === "private" ? <LockIcon size={14} className={styles.lock} aria-hidden="true" data-private="" /> : null}
              <span className={styles.count}>{foot.count}</span>
              <span className={styles.footWord}>{foot.word}</span>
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
  const { tipRef, keepIn } = useTipInside();
  return (
    <Link
      href="/upload"
      className={styles.vol}
      data-stop={ADD_STOP}
      tabIndex={tabIndex}
      aria-label="Add a book"
      style={{ "--w": "80px", "--w-phone": "60px" } as CSSProperties}
      onPointerEnter={keepIn}
      onFocus={keepIn}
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
