import { Skeleton } from "@/components/ui";
import styles from "./screenSkeleton.module.css";

/**
 * The neutral loading view of a screen in the app frame (design notes upload-reader-misc.md (e): flat blocks with a moving
 * sheen, no outline, no words). It stands for the shape that most screens share: a label, a title with one line under it, a
 * wide block and a side column (Add a book is the closest; Settings and the landing are near it at the top). It has no title
 * text, no link and no button, so it is right for any of them. The page says "Loading" to screen readers, once; the blocks
 * are hidden from them.
 */
export function ScreenSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <main id="main" className={styles.main} aria-busy="true">
      <p role="status" className="sr-only">
        {label}
      </p>
      <Skeleton shape="block" className={styles.label} />
      <div className={styles.head}>
        <Skeleton shape="block" className={styles.title} />
        <Skeleton shape="block" className={styles.line} />
      </div>
      <div className={styles.row}>
        <Skeleton shape="block" className={styles.zone} />
        <div className={styles.side}>
          <Skeleton shape="block" className={styles.panel} />
          <Skeleton shape="block" className={styles.panelLow} />
        </div>
      </div>
    </main>
  );
}
