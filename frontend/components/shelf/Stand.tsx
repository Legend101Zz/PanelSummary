"use client";

import type { FocusEvent, KeyboardEvent, ReactNode } from "react";
import { useRef, useState } from "react";
import { ChapterLabel, cx } from "@/components/ui";
import type { LibraryBook } from "@/lib/api";
import { moveOnShelf } from "./shelfKeys";
import { AddSlot, Volume } from "./Volume";
import styles from "./stand.module.css";

/** The night lamp over the stand. Drawn only when --app-lampdisp is block (dark). */
function Lamp() {
  return (
    <svg aria-hidden="true" focusable="false" width="120" height="90" viewBox="0 0 120 90" className={styles.lamp}>
      <path d="M60 0 V26" className={styles.lampCord} />
      <path d="M38 50 L48 26 H72 L82 50 Z" className={styles.lampShade} />
      <ellipse cx="60" cy="54" rx="10" ry="6" className={styles.lampBulb} />
      <path d="M44 66 L36 84 M60 68 V88 M76 66 L84 84" className={styles.lampRays} />
    </svg>
  );
}

/** The ink-drawn stand (B2): a wall with a dot screen, two wooden uprights, the lamp at night. */
export function StandFrame({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx(styles.stand, className)} data-stand="">
      <Lamp />
      {children}
    </div>
  );
}

/** One plank under a single row (the empty shelf and the skeleton). */
export function Plank() {
  return <div aria-hidden="true" className={styles.plank} />;
}

/** "01 Made by you" on its plate, at the frame's padding. */
export function ShelfLabel({ id, number = "01", loading = false }: { id?: string; number?: string; loading?: boolean }) {
  return (
    <div className={loading ? styles.skLabel : styles.labelWrap}>
      <ChapterLabel number={number} id={id} size={loading ? 18 : 22}>
        Made by you
      </ChapterLabel>
    </div>
  );
}

const SHELF_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

/**
 * The shelf of the books you made (B1 to B4): the volumes in one row that wraps onto more planks, then the "Add a book" slot
 * and the bookend. One volume is in the tab order; the arrow keys, Home and End move along the shelf (moveOnShelf, with the
 * number per row measured on the rendered row). "Saved from the feed" joins when the feed is on (not in step 1).
 */
export function Stand({ books, onPick }: { books: LibraryBook[]; onPick: (book: LibraryBook, spineEl: HTMLElement) => void }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const current = books.length ? Math.min(active, books.length - 1) : 0;

  const volumes = () => Array.from(rowRef.current?.querySelectorAll<HTMLElement>(":scope > [data-vol]") ?? []);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!SHELF_KEYS.has(e.key) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const list = volumes();
    const index = list.indexOf(e.target as HTMLElement);
    if (index < 0) return;
    // the volumes on the focused volume's line (same offsetTop) make one row
    const top = list[index].offsetTop;
    const perRow = list.filter((el) => el.offsetTop === top).length;
    const next = moveOnShelf(index, e.key, perRow, list.length);
    if (next === null) return;
    e.preventDefault();
    setActive(next);
    list[next].focus();
  }

  function onFocus(e: FocusEvent<HTMLDivElement>) {
    const index = volumes().indexOf(e.target as HTMLElement);
    if (index >= 0 && index !== current) setActive(index);
  }

  return (
    <StandFrame>
      <section aria-labelledby="shelf-made" className={styles.section}>
        <ShelfLabel id="shelf-made" />
        <div className={styles.shelf}>
          <div aria-hidden="true" className={styles.planks} />
          <div ref={rowRef} className={styles.row} onKeyDown={onKeyDown} onFocus={onFocus}>
            {books.map((book, i) => (
              <Volume key={book.id} book={book} onPick={onPick} tabIndex={i === current ? 0 : -1} />
            ))}
            <span className={styles.end}>
              <AddSlot />
              <span aria-hidden="true" className={styles.bookend} />
            </span>
            <span aria-hidden="true" className={styles.room}>
              <span className={styles.roomBox}>Room for more</span>
            </span>
          </div>
        </div>
      </section>
    </StandFrame>
  );
}
