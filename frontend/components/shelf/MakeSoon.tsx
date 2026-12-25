"use client";

import { makingKnown, useMe } from "@/lib/me";
import { FEED, makeLater } from "@/lib/words";
import { Button, Burst, FeedIcon } from "@/components/ui";
import styles from "./add.module.css";

/**
 * /upload for a person who cannot make manga (closed right now, or not open yet: makeLater): an empty state. Speed lines behind the title, the title, one line
 * that says what to do until then, and the way to it: the feed, where the public manga are. It holds no upload control of any kind.
 */
export function MakeSoon() {
  const words = makeLater(makingKnown(useMe()));
  return (
    <main id="main" className={styles.empty}>
      <div className={styles.emptyBox}>
        <span className={styles.emptyAnchor} aria-hidden="true">
          <Burst size={1500} />
        </span>
        <h1 className={styles.emptyH1}>{words.title}</h1>
        <p className={styles.emptyText}>{words.line}</p>
        <div className={styles.emptyActions}>
          <Button href="/feed" variant="secondary" size="lg" iconStart={<FeedIcon size={22} />}>
            {FEED.go}
          </Button>
        </div>
      </div>
    </main>
  );
}
