import type { ReactNode } from "react";
import { Button, FeedIcon, RetryIcon } from "@/components/ui";
import { FEED, SAVED_ROW } from "@/lib/words";
import { Plank, ShelfLabel, StandBooks, type StandBooksProps } from "./Stand";
import type { ShelfBook } from "./spine";
import styles from "./stand.module.css";

export interface SavedRowProps extends Pick<StandBooksProps, "onPick" | "outId"> {
  /** What the person saved, the newest save first; null before the first answer. */
  books: ShelfBook[] | null;
  /** The question failed. What is on the shelf already stays. */
  failed: boolean;
  onRetry: () => void;
  /** Its number on the stand: "02", or "01" where it is the only row. */
  number?: string;
}

/**
 * The stand's second shelf (B3Shelf): the manga of others that a person saved. It is loaded beside the first one and says what it has to say in its
 * own place, which has the same height with volumes and without. A saved manga that was made private, hidden or removed is not in the list, and
 * nothing is said about it.
 */
export function SavedRow({ books, failed, onRetry, onPick, outId, number = "02" }: SavedRowProps) {
  if (books?.length) return <StandBooks id="shelf-saved" number={number} title={SAVED_ROW.title} books={books} onPick={onPick} outId={outId} addSlot={false} />;
  let says: ReactNode = null;
  if (books) {
    says = (
      <>
        <p>{SAVED_ROW.empty}</p>
        {/* on a phone the feed is in the bar under it */}
        <span className={styles.deskOnly}>
          <Button href="/feed" variant="quiet" iconStart={<FeedIcon size={20} />}>
            {FEED.go}
          </Button>
        </span>
      </>
    );
  } else if (failed) {
    says = (
      <>
        <p role="alert">{SAVED_ROW.failed}</p>
        <Button variant="quiet" iconStart={<RetryIcon size={20} />} onClick={onRetry}>
          Try again
        </Button>
      </>
    );
  }
  return (
    <section aria-labelledby="shelf-saved" className={styles.section}>
      <ShelfLabel id="shelf-saved" number={number} title={SAVED_ROW.title} />
      <div className={styles.savedSays}>{says}</div>
      <Plank />
    </section>
  );
}
