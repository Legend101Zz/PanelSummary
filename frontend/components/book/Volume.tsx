"use client";

import type { BookDetail } from "@/lib/api";
import { SvgPage } from "@/components/SvgPage";
import { PauseIcon, cx } from "@/components/ui";
import { SpineMark, surname } from "@/components/shelf/Volume";
import { spineColour } from "@/components/shelf/spine";
import type { BookPageState } from "./pageState";
import styles from "./book-hero.module.css";

/**
 * The states of the book page, plus "reading" (the PDF is still being read: bookPageState is not asked then) and "loading"
 * (the book is here, its editions are not yet: no state is shown, so no wrong badge flashes).
 */
export type HeroState = BookPageState | "reading" | "loading";

/** States whose volume shows page 1 as its cover (when page 1 is drawn). */
const PAGE_ONE: ReadonlySet<HeroState> = new Set(["queued", "drawing", "ready1", "stopped", "partial", "finished"]);
/** States with nothing drawn: the dashed "Not drawn yet" cover. */
const NOT_DRAWN: ReadonlySet<HeroState> = new Set(["reading", "before", "choose", "ink", "review", "run-failed"]);

export interface VolumeProps {
  book: Pick<BookDetail, "id" | "title" | "author">;
  state: HeroState;
  /** Page 1, once it is drawn and loaded. */
  coverSvg: string | null;
  /** Pages drawn and pages planned (0 before the plan). */
  drawn: number;
  total: number;
  /** How far up the spine band is inked, 0..1 (inkedFraction). Shown while drawing. */
  inked: number;
}

/**
 * Soft hyphens in the long words of the lettering on the volume, so a word too wide for the cover breaks with a hyphen.
 * Chrome never hyphenates a capitalised word itself, and the phone cover is about 91 px wide. Four letters or more stay
 * on each side of a break. The lettering is decoration (the h1 beside it is the title), so this never reaches a screen reader.
 */
export function softHyphens(title: string): string {
  return title.replace(/\p{L}{10,}/gu, (w) => w.slice(0, 4) + w.slice(4, -4).replace(/(\p{L})/gu, "$1\u00AD") + w.slice(-4));
}

/** The foot of the volume: the Anton count and the word under it, long on a desktop ("6 of 18", "pages drawn"), short on a phone ("6/18", "drawn"). */
function footOf(state: HeroState, drawn: number, total: number): { wide: string; narrow: string; word: string; narrowWord: string } {
  const counting = (state === "queued" || state === "drawing" || state === "ready1" || state === "stopped" || state === "partial") && total > 0;
  // a finished book with pages missing says how many are drawn, like its spine on the shelf
  if (counting && !(state === "partial" && drawn >= total)) {
    return { wide: `${drawn} of ${total}`, narrow: `${drawn}/${total}`, word: "pages drawn", narrowWord: "drawn" };
  }
  const n = state === "finished" || state === "partial" ? total : 0;
  const word = n === 1 ? "page" : "pages";
  return { wide: String(n), narrow: String(n), word, narrowWord: word };
}

/**
 * The volume on the book page (components.md section 26, book-page.md section 2): a panel in the book's spine colour, tilted
 * one degree, with a darker spine band, the title and the author's surname, a cover and the page count at the foot. The cover
 * is a dashed "Not drawn yet" sheet, page 1 once it is drawn, or a torn hatched sheet with "?!" when the PDF could not be read.
 * While drawing, the spine band inks up from the bottom; a stopped book has a sky ribbon with a pause mark.
 * The words on it repeat the heading and the badge, so only page 1 is named for assistive technology.
 */
export function Volume({ book, state, coverSvg, drawn, total, inked }: VolumeProps) {
  const colour = spineColour(book.id);
  const long = book.title.length > 24;
  const name = surname(book.author ?? "");
  const foot = footOf(state, drawn, total);
  const showInk = state === "drawing" || state === "ready1";
  const stopped = state === "stopped";

  let cover;
  if (state === "unreadable") {
    cover = (
      <span className={cx(styles.cover, styles.torn)} aria-hidden="true">
        <span className={styles.huh}>?!</span>
      </span>
    );
  } else if (PAGE_ONE.has(state) && coverSvg) {
    cover = (
      <span className={cx(styles.cover, styles.pageOne)} role="img" aria-label={`${book.title}, page 1, used as the cover.`}>
        <SvgPage svg={coverSvg} decorative />
      </span>
    );
  } else {
    cover = (
      <span className={cx(styles.cover, styles.blank)} aria-hidden="true">
        <SpineMark className={styles.blankMark} />
        {NOT_DRAWN.has(state) ? <span>Not drawn yet</span> : null}
      </span>
    );
  }

  return (
    <div className={cx(styles.volume, styles[colour], long && styles.long, stopped && styles.ribboned)} data-volume={state}>
      <span className={styles.spine} aria-hidden="true" />
      {showInk ? <span className={styles.inkBand} aria-hidden="true" style={{ height: `${Math.min(1, Math.max(0, inked)) * 100}%` }} /> : null}
      {stopped ? (
        <span className={styles.ribbon} aria-hidden="true" data-ribbon="true">
          <PauseIcon size={16} strokeWidth={3} />
        </span>
      ) : null}
      <span className={styles.vTitle} aria-hidden="true">
        <span className={styles.vName}>{softHyphens(book.title)}</span>
        {name ? <span className={styles.vAuthor}>{name}</span> : null}
      </span>
      {cover}
      {state === "loading" ? null : (
      <span className={styles.count} aria-hidden="true">
        <span className={styles.countNum}>
          <span className={styles.wide}>{foot.wide}</span>
          <span className={styles.narrow}>{foot.narrow}</span>
        </span>
        <span className={styles.countWord}>
          <span className={styles.wide}>{foot.word}</span>
          <span className={styles.narrow}>{foot.narrowWord}</span>
        </span>
      </span>
      )}
    </div>
  );
}
