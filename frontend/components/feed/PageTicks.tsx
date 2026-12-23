import styles from "./feed.module.css";

/** One tick for each drawn page: read (ink), this one (sky, taller), to come. Decoration: "Page 3 of 18" stands beside it. `at` counts from 0. */
export function PageTicks({ count, at }: { count: number; at: number }) {
  return (
    <span aria-hidden="true" className={styles.ticks} data-many={count > 30 || undefined}>
      {Array.from({ length: count }, (_, i) => (
        <span key={i} data-tick={i < at ? "read" : i === at ? "now" : "ahead"} />
      ))}
    </span>
  );
}
