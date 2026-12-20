"use client";

import { useEffect, useRef } from "react";
import { useCanMake } from "@/lib/me";
import { shelfLabel } from "@/lib/words";
import { SvgPage } from "@/components/SvgPage";
import { BookIcon, Burst, Button, ShelfIcon } from "@/components/ui";
import { finLine, finSentence } from "./fin";
import styles from "./fin.module.css";

export interface FinProps {
  title: string;
  /** The number of pages that were drawn (and so read). */
  pages: number;
  /** The pages of the plan that were not drawn. */
  missing: number;
  /** The last page as drawn (its persisted SVG), or null when that page was not drawn. */
  lastPageSvg: string | null;
  /** The book page: the one main action. */
  bookHref: string;
  /** Who made the book, as the server says it for this reader. Null until the book is known. */
  madeBy?: { mine: boolean; owner_handle: string | null } | null;
}

/**
 * The end of a finished manga ("FIN on your own manga", design B): the last page beside the word FIN, the line,
 * and the way on. Share and "Next manga" wait for later steps. No paid control lives here.
 * It fills the reading area and sits over the page, which stays where it was. A screen reader hears the heading:
 * focus moves to it when FIN opens (it is not a button, so nothing can be pressed by mistake).
 */
export function Fin({ title, pages, missing, lastPageSvg, bookHref, madeBy = null }: FinProps) {
  // the last page of the plan, drawn or not
  const lastPage = pages + missing;
  const canMake = useCanMake();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section className={styles.fin} aria-labelledby="fin-heading">
      {lastPageSvg ? (
        <figure className={styles.figure}>
          <div className={styles.page} role="img" aria-label={`${title}, page ${lastPage}, the last page`}>
            <SvgPage svg={lastPageSvg} decorative className={styles.art} />
          </div>
          <figcaption className={styles.caption}>Page {lastPage}, the last page</figcaption>
        </figure>
      ) : null}
      <div className={styles.copy}>
        <Burst size={900} className={styles.burst} />
        <h1 id="fin-heading" ref={headingRef} tabIndex={-1} className={styles.word}>
          FIN
        </h1>
        <p className={styles.line}>{finLine(title, pages, madeBy)}</p>
        <p className={styles.read}>{finSentence(pages, missing)}</p>
        <div className={styles.actions}>
          <Button variant="primary" size="lg" href={bookHref} iconStart={<BookIcon size={22} />} className={styles.main}>
            Book page
          </Button>
        </div>
        <Button variant="quiet" size="sm" href="/" iconStart={<ShelfIcon size={20} />} className={styles.shelf}>
          {shelfLabel(canMake)}
        </Button>
      </div>
    </section>
  );
}
