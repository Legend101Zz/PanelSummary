import { Skeleton, cx } from "@/components/ui";
import { LOADING } from "@/lib/words";
import styles from "./settings.module.css";

/** The shape of a chapter: a label and its rows, in a card as tall as the chapter it stands for (the stylesheet holds the height). */
function ChapterShape({ chapter, className, rows }: { chapter: string; className: string; rows: number }) {
  return (
    <div className={cx(styles.skelCard, className)} data-skeleton-chapter={chapter}>
      <Skeleton shape="block" className={styles.skelLabel} />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} shape="block" className={styles.skelRow} />
      ))}
    </div>
  );
}

/**
 * Settings while we ask who this is (accounts on): the title, a hidden shape where the contents strip will be, and the shapes of the two
 * chapters every person has first (Reading and Look). The page stands where the real one does, so nothing moves when the person is known.
 * The stylesheet sizes the strip and the lede for the view this browser last saw (guest, member or maker): that is space only. No link,
 * no control and no word that depends on the person is drawn here, and nothing here comes from the remembered view.
 */
export function SettingsSkeleton() {
  return (
    <main id="main" className={styles.main} aria-busy="true" data-skeleton="settings">
      <p role="status" className="sr-only">
        {LOADING}
      </p>
      <div className={styles.top}>
        <h1 className={styles.h1}>Settings</h1>
        <div className={styles.toc} data-skeleton-strip="" aria-hidden="true">
          <Skeleton shape="block" className={styles.skelStrip} />
        </div>
      </div>
      <div className={styles.chapters} aria-hidden="true">
        <Skeleton shape="block" className={styles.skelLede} />
        <ChapterShape chapter="reading" className={styles.skelReading} rows={2} />
        <ChapterShape chapter="look" className={styles.skelLook} rows={3} />
      </div>
    </main>
  );
}
