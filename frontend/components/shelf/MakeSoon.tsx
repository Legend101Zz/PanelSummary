"use client";

import { useCanMake } from "@/lib/me";
import { VISITOR, shelfButton } from "@/lib/words";
import { Button } from "@/components/ui";
import styles from "./add.module.css";

/**
 * /upload for a signed-in person who cannot make manga yet: one title, one sentence of why nothing is here, and the way back.
 * It holds no upload control of any kind. The way back says "the shelf" (Go to my shelf only for the maker).
 */
export function MakeSoon() {
  const canMake = useCanMake();
  return (
    <main id="main" className={styles.soon}>
      <h1 className={styles.h1}>{VISITOR.soon}</h1>
      <Button href="/" variant="secondary" size="lg">
        {shelfButton(canMake)}
      </Button>
    </main>
  );
}
