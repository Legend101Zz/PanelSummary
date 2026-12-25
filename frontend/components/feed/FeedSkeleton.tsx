import { Skeleton, cx } from "@/components/ui";
import { FeedTop } from "./FeedTop";
import styles from "./feed.module.css";

/** A card that is still to come: the same boxes in the same places, with nothing in them. */
export function FeedSkeleton() {
  return (
    <div aria-hidden="true" className={styles.card}>
      <div className={styles.pageCol}>
        <div className={styles.stack}>
          <div className={styles.sheet}>
            <Skeleton className={styles.artLoading} />
          </div>
        </div>
        <div className={styles.pager}>
          <span className={styles.ticks}>
            {Array.from({ length: 18 }, (_, i) => (
              <Skeleton key={i} />
            ))}
          </span>
        </div>
      </div>
      <div className={styles.switcherBox}>
        <Skeleton width={56} height={56} />
        <Skeleton width={56} height={56} />
      </div>
      <div className={styles.side}>
        <div className={cx(styles.panel, styles.skPanel)}>
          <Skeleton width="60%" height={14} />
          <Skeleton width="85%" height={34} />
          <Skeleton width="50%" height={18} />
          <Skeleton width="100%" height={64} />
          <Skeleton width="100%" height={56} />
          <Skeleton width="100%" height={48} />
        </div>
        <div className={styles.skRow}>
          <Skeleton width={40} height={40} className={styles.skRound} />
          <span className={styles.skLines}>
            <Skeleton width="70%" height={18} />
            <Skeleton width="45%" height={14} />
          </span>
          <Skeleton width={88} height={44} />
        </div>
      </div>
    </div>
  );
}

/** The whole screen while the route and the first answer load (B3FeedLoading). */
export function FeedLoading() {
  return (
    <main id="main" className={styles.screen} aria-busy="true">
      <p role="status" className="sr-only">
        Loading the feed
      </p>
      <FeedTop />
      <div className={styles.list}>
        <div className={styles.slot}>
          <FeedSkeleton />
        </div>
      </div>
    </main>
  );
}
