"use client";

import { useRef, useState, type ReactNode } from "react";
import type { BookDetail, BookParts, EditionDetail } from "@/lib/api";
import { isActive } from "@/lib/api";
import { failedReason, readButton, stageLine, stoppedLine } from "@/lib/words";
import { ShareButton, canShare } from "@/components/share/ShareButton";
import { partToShare } from "@/components/share/partToShare";
import { BookIcon, Button, Notice, StopIcon } from "@/components/ui";
import { BookHero, heroMadeBy, type HeroState } from "./BookHero";
import { Contents } from "./ContentsAbout";
import { InLine, useTakesFocus } from "./FreePages";
import { PagesGrid } from "./PagesGrid";
import { bookPageState, type BookPageState } from "./pageState";
import { StatusRegions } from "./StatusRegions";
import styles from "./Book.module.css";

/**
 * What a reader's page shows for the state of the book. Only what a reader may know: a book still being read says so, a run that
 * is waiting for the maker's approval or failed before any page looks like a book that is not drawn yet, and nothing says why a
 * run stopped.
 */
export function visitorState(book: Pick<BookDetail, "status"> & Partial<Pick<BookDetail, "mine" | "can_edit">>, edition: EditionDetail | null): HeroState {
  if (book.status === "uploaded" || book.status === "parsing") return "reading";
  const state = bookPageState(book, edition, { choosing: false, firstPageJustArrived: false });
  // that a run waits is for the person whose run it is, and for the site owner: others see what is drawn
  if (!book.mine && !book.can_edit) {
    if (edition?.status === "queued" && !edition.pages.some((p) => p.status === "accepted")) return "before";
    if (state === "queued") return "drawing";
  }
  return state === "review" || state === "run-failed" || state === "choose" ? "before" : state;
}

/**
 * What became of a Stop that was asked for while this page was open, once the run is over: how far the drawing got, or that it was done first.
 * null: none was, or it did not go through (then `stopError` says so), or the book is drawn again.
 */
function useStopAnswer(stoppable: boolean, stopping: boolean, edition: EditionDetail | null): string | null {
  const [asked, setAsked] = useState(false);
  if (stoppable && asked !== stopping) setAsked(stopping);
  if (!asked || stoppable || !edition) return null;
  const total = edition.page_total || edition.pages.length;
  if (edition.status === "complete" || edition.status === "completed_with_failures") return stageLine(edition.status, edition.pages, total);
  return stoppedLine(edition.pages.filter((p) => p.status === "accepted").length, total);
}

export interface VisitorBookProps {
  bookId: string;
  book: BookDetail;
  /** The newest edition, or null before the first run. The page passes this only once the editions list has answered (bookReady). */
  edition: EditionDetail | null;
  coverSvg: string | null;
  /** The saved reading place of this browser (a drawn page 2 or later), or null. */
  lastRead: number | null;
  parts?: BookParts | null;
  /** Keep private, for an owner who may edit the book but not make: it is the only control a reader's page can have. */
  keepPrivate?: ReactNode;
  /** Read the book again: the share menu made or found something. */
  onShare?: () => void;
  /** Remove this book, the last control of the page. It draws itself only for the person who has the book. */
  removeBook?: ReactNode;
  /** For who may edit the book: the site owner on a member's book, and its maker while making is closed (a run of theirs keeps its place in the line). They may stop it. */
  onStop?: () => void;
  stopping?: boolean;
  stopError?: string | null;
}

/**
 * The book page of a person who did not make the book, and of nobody else's making controls: the hero with who made it, the
 * read button, the pages and the contents. "Stop drawing" is the one control over a run, for who may edit the book. No paid button, no
 * estimate, no cost, no page beats, no stop reason and no source link (unless the person may see the source). Every number it shows is one
 * of the reduced views the server gives.
 */
export function VisitorBook({ bookId, book, edition, coverSvg, lastRead, parts, keepPrivate, onShare, removeBook, onStop, stopping = false, stopError = null }: VisitorBookProps) {
  const state = visitorState(book, edition);
  const acceptedCount = edition?.pages.filter((p) => p.status === "accepted").length ?? 0;
  const page1Accepted = edition?.pages.some((p) => p.page_number === 1 && p.status === "accepted") ?? false;
  const canRead = !!edition && (page1Accepted || (!isActive(edition.status) && acceptedCount > 0));
  const { label, hint } = readButton(lastRead);
  const href = edition ? `/books/${bookId}/read?edition=${edition.id}&page=${lastRead ?? 1}` : "#";
  const sectionTitles = Object.fromEntries(book.sections.map((s) => [s.id, s.title]));
  const stoppable = state === "queued" || state === "drawing";
  const mayStop = !!onStop && book.can_edit;
  const stopAnswer = useStopAnswer(stoppable, stopping, edition);
  const answerRef = useTakesFocus<HTMLParagraphElement>(mayStop && stopAnswer !== null);
  // The site owner can make a member's manga private here, and then nobody but its maker can share it. Its place stays, so that the switch under it does not move.
  const sharable = canShare(book);
  const hadShare = useRef(false);
  if (sharable) hadShare.current = true;
  const gridState: BookPageState = state === "reading" || state === "loading" ? "drawing" : state;
  return (
    <main id="main" className={styles.main} data-state={state} data-page="visitor">
      {/* always there for who may stop the run: a live region must be in the page before it speaks */}
      {mayStop ? <StatusRegions run={stoppable && stopping ? "Stopping" : (stopAnswer ?? "")} note={null} /> : null}
      <BookHero book={book} edition={edition} state={state} coverSvg={coverSvg} madeBy={heroMadeBy(book)}>
        {state === "queued" && edition?.queue ? (
          <div className={styles.panel}>
            <InLine queue={edition.queue} stopping={stopping} mine={book.mine} />
          </div>
        ) : null}
        {/* the button is gone with the run: the answer stands in its place and takes the focus it had */}
        {mayStop && stopAnswer ? (
          <p ref={answerRef} tabIndex={-1} className={styles.stopAnswer} data-stop-answer="">
            {stopAnswer}
          </p>
        ) : null}
        {stoppable && mayStop ? (
          <div className={styles.actions}>
            <Button variant="secondary" size="sm" className={styles.keepSize} iconStart={<StopIcon size={18} />} onClick={onStop} disabled={stopping}>
              {stopping ? "Stopping" : "Stop drawing"}
            </Button>
          </div>
        ) : null}
        {canRead ? (
          <div className={styles.actions}>
            <Button variant="primary" size="lg" href={href} iconStart={<BookIcon size={22} />}>
              {label}
            </Button>
            {hadShare.current ? <ShareButton book={book} part={partToShare(edition, book)} size="lg" onChange={onShare} className={sharable ? undefined : styles.unseen} /> : null}
          </div>
        ) : null}
        {canRead && hint ? <p className={styles.soft}>{hint}</p> : null}
        {/* under the buttons: it comes after a press, and neither of them may move then */}
        {stoppable && stopError ? (
          <Notice tone="needs" role="alert">
            {stopError}
          </Notice>
        ) : null}
        {state === "unreadable" ? <p className={styles.soft}>{failedReason(book.error)}</p> : null}
        {keepPrivate}
      </BookHero>
      {edition && edition.pages.length > 0 ? (
        <PagesGrid bookId={bookId} edition={edition} state={gridState} sectionTitles={sectionTitles} canRedraw={false} redrawing={null} onRedraw={() => undefined} showBeats={false} />
      ) : null}
      <div className={styles.lower}>
        <Contents bookId={bookId} book={book} edition={edition} parts={parts} canSeeSource={book.can_see_source} />
      </div>
      {removeBook}
    </main>
  );
}
