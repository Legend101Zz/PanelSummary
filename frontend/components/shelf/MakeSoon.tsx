"use client";

import { useCanMake } from "@/lib/me";
import { VISITOR, shelfButton } from "@/lib/words";
import { Button, Burst } from "@/components/ui";
import styles from "./add.module.css";

/**
 * /upload for a signed-in person who cannot make manga yet: an empty state. Speed lines behind the title, the title, one line
 * that says what to do until then, and the way back. It holds no upload control of any kind. The way back says "the shelf"
 * (Go to my shelf only for the maker).
 */
export function MakeSoon() {
  const canMake = useCanMake();
  return (
    <main id="main" className={styles.empty}>
      <div className={styles.emptyBox}>
        <span className={styles.emptyAnchor} aria-hidden="true">
          <Burst size={1500} />
        </span>
        <h1 className={styles.emptyH1}>{VISITOR.soon}</h1>
        <p className={styles.emptyText}>{VISITOR.soonLine}</p>
        <div className={styles.emptyActions}>
          <Button href="/" variant="secondary" size="lg">
            {shelfButton(canMake)}
          </Button>
        </div>
      </div>
    </main>
  );
}
