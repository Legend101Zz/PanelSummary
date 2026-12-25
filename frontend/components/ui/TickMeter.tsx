import { cx } from "./cx";
import styles from "./TickMeter.module.css";

export interface TickMeterProps {
  /** The free pages left. */
  left: number;
  /** The free pages of an account. */
  limit: number;
  className?: string;
}

/**
 * The free pages as ticks: "Free pages: 6 of 10 left" over one tick for each page, the pages left in ink and the used ones as clear, dashed
 * boxes (a shape, not only a colour). One picture with one name for assistive technology; the words over it say the same.
 */
export function TickMeter({ left, limit, className }: TickMeterProps) {
  const total = Math.max(0, Math.floor(limit));
  const rest = Math.min(total, Math.max(0, Math.floor(left)));
  return (
    <div className={cx(styles.root, className)}>
      <p className={styles.head} aria-hidden="true">
        Free pages: <span className={styles.num}>{rest}</span> of {total} left
      </p>
      <div className={styles.ticks} role="img" aria-label={`${rest} of ${total} free pages left`}>
        {Array.from({ length: total }, (_, i) => (
          <span key={i} data-tick={i < rest ? "left" : "used"} className={cx(styles.tick, i < rest ? styles.left : styles.used)} />
        ))}
      </div>
    </div>
  );
}
