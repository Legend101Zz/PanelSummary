"use client";

import { makingKnown, useCanMake, useMe } from "@/lib/me";
import { makeLater, shelfButton } from "@/lib/words";
import { Button, Burst } from "@/components/ui";
import styles from "./add.module.css";

/**
 * /upload for a person who cannot make manga (closed right now, or not open yet: makeLater): an empty state. Speed lines behind the title, the title, one line
 * that says what to do until then, and the way back. It holds no upload control of any kind. The way back says "the shelf"
 * (Go to my shelf only for the maker).
 */
export function MakeSoon() {
  const canMake = useCanMake();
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
          <Button href="/" variant="secondary" size="lg">
            {shelfButton(canMake)}
          </Button>
        </div>
      </div>
    </main>
  );
}
