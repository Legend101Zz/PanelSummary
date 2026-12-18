import { Skeleton } from "@/components/ui";
import styles from "./Book.module.css";
import hero from "./book-hero.module.css";

/**
 * The loading state of the book page, in the shape of the hero: the back link, the volume and the info column.
 * A skeleton has no edge and no text, so it never looks like a cover with no art. The page says "Loading" to screen readers.
 */
export function BookSkeleton() {
  return (
    <main id="main" className={styles.main} aria-busy="true">
      <p className="sr-only" role="status">
        Loading the book
      </p>
      <div className={hero.top}>
        <div className={hero.back}>
          <Skeleton shape="line" width={110} height={22} />
        </div>
        <div className={hero.hero}>
          <div className={hero.coverWrap}>
            <div className={hero.skVolume}>
              <Skeleton shape="block" width="100%" height="100%" />
            </div>
          </div>
          <div className={hero.info}>
            <Skeleton shape="line" width="55%" height={18} />
            <Skeleton shape="line" width="80%" height={56} />
            <Skeleton shape="line" width="45%" height={24} />
          </div>
          <div className={hero.body}>
            <div className={styles.skRows}>
              <Skeleton shape="line" width="60%" height={22} />
              <Skeleton shape="line" width="70%" height={22} />
              <Skeleton shape="block" width={220} height={56} />
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
