"use client";

import type { FocusEvent, KeyboardEvent, ReactNode } from "react";
import { useRef, useState } from "react";
import { ChapterLabel, cx } from "@/components/ui";
import { moveOnShelf, rovingStop, stopOnNextLine, type StopBox } from "./shelfKeys";
import type { ShelfBook } from "./spine";
import { NightLamp } from "./Lamp";
import { ADD_STOP, AddSlot, Volume } from "./Volume";
import styles from "./stand.module.css";

/**
 * When the plate (the stand's title) shows: always, or only from 821 px, where the page's own heading is not right above it. "saved": always, and
 * it is "Saved from the feed", the longest one, so the lamp hangs further along, and on a phone the plate is smaller (stand.module.css).
 */
export type PlateShows = "always" | "wide" | "saved";

/**
 * The ink-drawn stand (B2): a wall with a dot screen, two wooden uprights, the lamp over it and the lamp's light.
 * The light is its own layer under the books, drawn from the bulb (--lamp-at); the lamp comes last in the page, so Tab
 * reaches the shelf's own stop first. What stands on it is one slot between the light and the lamp: when it changes (the
 * skeleton, the books, the bare shelf), React keeps the lamp, so it stays the same element and keeps focus.
 * On a tall wall the shelves stand in the middle: the part above them, where the lamp's cord hangs (data-cord), is half of what
 * its shelves with one row each leave free in the window. It is worked out from the window, not from what is on the shelves, so the
 * first row does not move when the books arrive, and further rows grow below it (stand.module.css). `loading`: how many shelves
 * are coming is what this browser saw last. The field below starts at the shelves
 * and holds them, the light and the lamp. With no free wall, and on a page that does not say what it holds around the stand,
 * the shelves start at the top.
 */
export function StandFrame({ children, className, plate = "always", loading = false }: { children: ReactNode; className?: string; plate?: PlateShows; loading?: boolean }) {
  return (
    <div className={cx(styles.stand, loading && styles.skStand, className)} data-stand="" data-plate={plate}>
      <div aria-hidden="true" className={cx(styles.hang, loading && styles.skHang)} data-cord="">
        <svg focusable="false" viewBox="0 0 60 1" preserveAspectRatio="none">
          <path d="M30 0 V1" />
        </svg>
      </div>
      <div className={styles.field}>
        <div aria-hidden="true" className={styles.light} data-light="" />
        <div className={styles.group}>{children}</div>
        <NightLamp />
      </div>
    </div>
  );
}

/** One plank under a single row (the empty shelf and the skeleton). */
export function Plank() {
  return <div aria-hidden="true" className={styles.plank} />;
}

/**
 * "01 Made by you" on its plate, at the frame's padding. The title is "Public manga" on the stand a reader sees. While the shelf loads we
 * do not know whose stand it is, so the plate is blank: the real plate's row and size, with no number and no words.
 */
export function ShelfLabel({ id, number = "01", loading = false, title = "Made by you" }: { id?: string; number?: string; loading?: boolean; title?: string }) {
  if (loading)
    return (
      <div className={cx(styles.labelWrap, styles.skLabel)} data-plate-row="" aria-hidden="true">
        <ChapterLabel size={22} as="p">
          <span className={styles.skBlank}>{"\u00a0"}</span>
        </ChapterLabel>
      </div>
    );
  return (
    <div className={styles.labelWrap} data-plate-row="">
      <ChapterLabel number={number} id={id} size={22}>
        {title}
      </ChapterLabel>
    </div>
  );
}

/**
 * The stand of a shelf that could not load: the same wall, plate, plank and lamp, with nothing on it (no book, no Add a book slot,
 * no bookend, no "Room for more"), so that when Try again works the books arrive onto it and nothing else moves. Its one row holds
 * a blank spine's height, which gives the plank the place it has under the books. The section is hidden from assistive technology:
 * it holds nothing to read; the lamp stays.
 */
export function BareStand({ title, plate = "always" }: { title?: string; plate?: PlateShows }) {
  return (
    <StandFrame plate={plate}>
      <BareShelf title={title} />
    </StandFrame>
  );
}

/** What stands on the BareStand (the shelf screen puts it in its own frame). */
export function BareShelf({ title }: { title?: string }) {
  return (
    <section aria-hidden="true" className={styles.section}>
      <ShelfLabel title={title} />
      <div className={styles.shelf}>
        <div aria-hidden="true" className={styles.planks} />
        <div aria-hidden="true" className={cx(styles.plank, styles.lastPlank)} />
        <div className={styles.row}>
          <span className={styles.bare} />
        </div>
      </div>
    </section>
  );
}

/** Where a stop stands on the stand, in layout pixels: with no lift and no tilt, and the same for every row. */
function boxOf(stop: HTMLElement): StopBox {
  const box = { top: 0, left: 0, width: stop.offsetWidth, height: stop.offsetHeight };
  for (let el: HTMLElement | null = stop; el && !el.hasAttribute("data-stand"); el = el.offsetParent as HTMLElement | null) {
    box.top += el.offsetTop;
    box.left += el.offsetLeft;
  }
  return box;
}

const SHELF_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

/**
 * The shelf of the books you made (B1 to B4): the volumes in one row that wraps onto more planks, then the "Add a book" slot
 * and the bookend. The volumes and the slot are the stops of the arrow keys; one of them is in the tab order. Left, right,
 * Home and End move along the shelf (moveOnShelf); up and down go to the nearest stop on the line above or below
 * (stopOnNextLine, measured on the rendered stand), also onto the stand's other shelf. The stop is
 * remembered by book id, so a poll that adds or reorders books keeps it. "Saved from the feed" is a shelf of its own under it (SavedRow).
 * plate "wide": the plate shows only at 821 px and up (the public shelf, where the h1 says the same on a phone).
 */
export function Stand({ plate = "always", ...shelf }: StandBooksProps & { plate?: PlateShows }) {
  return (
    <StandFrame plate={plate}>
      <StandBooks {...shelf} />
    </StandFrame>
  );
}

export interface StandBooksProps {
  books: ShelfBook[];
  onPick: (book: ShelfBook, spineEl: HTMLElement) => void;
  /** The volume that is picked up (its slot stays empty), if any. */
  outId?: string | null;
  /** The plate over the shelf; "Made by you" when not given. */
  title?: string;
  /** The number on the plate, and the id of its heading: the first shelf's unless given. */
  number?: string;
  id?: string;
  /** The "Add a book" slot at the end of the row: only for the person who can make. */
  addSlot?: boolean;
}

/** What stands on the Stand: the plate, the planks and the row of volumes (the shelf screen puts it in its own frame). */
export function StandBooks({ books, onPick, outId = null, title, number, id = "shelf-made", addSlot = true }: StandBooksProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [remembered, setRemembered] = useState<string | null>(null);
  const current = rovingStop(addSlot ? [...books.map((b) => b.id), ADD_STOP] : books.map((b) => b.id), remembered);

  const stops = (within: Element | null | undefined) => Array.from(within?.querySelectorAll<HTMLElement>("[data-stop]") ?? []);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!SHELF_KEYS.has(e.key) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // up and down go to the nearest stop on the line above or below, on either shelf of the stand (measured now: lines change
    // with the width); left, right, Home and End move along this shelf
    const vertical = e.key === "ArrowUp" || e.key === "ArrowDown";
    const list = stops(vertical ? rowRef.current?.closest("[data-stand]") : rowRef.current);
    const index = list.indexOf(e.target as HTMLElement);
    if (index < 0) return;
    const next = vertical ? stopOnNextLine(list.map(boxOf), index, e.key === "ArrowUp" ? "up" : "down") : moveOnShelf(index, e.key, 1, list.length);
    if (next === null) return;
    e.preventDefault();
    // the shelf it stands on remembers it (onFocus)
    list[next].focus();
  }

  function onFocus(e: FocusEvent<HTMLDivElement>) {
    const stop = (e.target as HTMLElement).dataset?.stop;
    if (stop && stop !== current) setRemembered(stop);
  }

  return (
    <section aria-labelledby={id} className={styles.section}>
      <ShelfLabel id={id} title={title} number={number} />
      <div className={styles.shelf}>
        <div aria-hidden="true" className={styles.planks} />
        <div aria-hidden="true" className={cx(styles.plank, styles.lastPlank)} />
        <div ref={rowRef} className={styles.row} onKeyDown={onKeyDown} onFocus={onFocus}>
          {books.map((book) => (
            <Volume key={book.id} book={book} onPick={onPick} tabIndex={book.id === current ? 0 : -1} out={book.id === outId} />
          ))}
          <span className={styles.end}>
            {addSlot ? <AddSlot tabIndex={current === ADD_STOP ? 0 : -1} /> : null}
            <span aria-hidden="true" className={cx(styles.bookend, id === "shelf-saved" && styles.lastEnd)} />
          </span>
          {/* "Room for more" invites adding a book: only the person who can add one sees it */}
          {addSlot ? (
            <span aria-hidden="true" className={styles.room}>
              <span className={styles.roomBox}>Room for more</span>
            </span>
          ) : null}
        </div>
      </div>
    </section>
  );
}
