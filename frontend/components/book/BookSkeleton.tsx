import { Skeleton, cx } from "@/components/ui";
import styles from "./Book.module.css";
import hero from "./book-hero.module.css";

/**
 * The loading state of the book page, in the shape of the hero: the back link, the volume, the info column and the card under it
 * (the boxes have the sizes of the loaded page at 1440 and at 390: the page does not jump when the book arrives).
 * A skeleton has no edge and no text, so it never looks like a cover with no art. The page says "Loading" to screen readers.
 */
export function BookSkeleton() {
  return (
    <main id="main" className={styles.main} aria-busy="true">
      <p className="sr-only" role="status">
        Loading the book
      </p>
      <div className={hero.top}>
        {/* the back link is 44 px tall; the block is a line in the middle of that height */}
        <div className={cx(hero.back, hero.skBack)}>
          <Skeleton shape="line" width={110} height={22} />
        </div>
        <div className={hero.hero}>
          <div className={hero.coverWrap}>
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
            <Skeleton shape="block" width="100%" height="var(--sk-card)" />
            <Skeleton shape="line" width="60%" height={20} />
            <Skeleton shape="line" width="30%" height={20} />
            <div className={styles.skActions}>
              <Skeleton shape="block" width={222} height={56} />
              <Skeleton shape="block" width={150} height={56} />
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
