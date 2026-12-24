import { Burst, Skeleton, cx } from "@/components/ui";
import styles from "./Book.module.css";
import hero from "./book-hero.module.css";

/**
 * The loading state of the book page, in the shape of the hero: the back link, the volume, the info column and the card under it, in the
 * same `.top` (its blocks fit inside the height the finished page has: a guest's, or the maker's for the remembered maker view) and with the same speed lines behind the volume. The page shows it until
 * the book and its editions have both answered (bookReady), then draws the whole top in one step.
 * A skeleton has no edge and no text, so it never looks like a cover with no art. The page says "Loading" to screen readers.
 */
export function BookSkeleton() {
  return (
    <main id="main" className={styles.main} aria-busy="true">
      <p className="sr-only" role="status">
        Loading the book
      </p>
      <div className={cx(hero.top, hero.skTop)} aria-hidden="true" data-reserve="book-top">
        {/* the back link is 44 px tall; the block is a line in the middle of that height */}
        <div className={cx(hero.back, hero.skBack)}>
          <Skeleton shape="line" width={110} height={22} />
        </div>
        <div className={hero.hero}>
          <div className={hero.coverWrap}>
            <Burst size={820} className={hero.burst} />
            <div className={hero.skVolume}>
              <Skeleton shape="block" width="100%" height="100%" />
            </div>
          </div>
          <div className={hero.info}>
            <Skeleton shape="line" width="55%" height={20} />
            <Skeleton shape="block" width="100%" height="var(--sk-title)" />
            <Skeleton shape="line" width="45%" height={30} />
          </div>
          <div className={hero.body}>
            {/* the maker's finished book has a card here (the run summary); a guest's has the buttons alone. The card is empty and only the remembered maker view shows it */}
            <div className={hero.skCard} aria-hidden="true" data-reserve="book-card">
              <Skeleton shape="block" width="100%" height="100%" />
            </div>
            <div className={styles.skActions}>
              <Skeleton shape="block" width={222} height={56} />
              <Skeleton shape="block" width={130} height={56} />
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
