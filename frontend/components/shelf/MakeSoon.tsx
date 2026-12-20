import { VISITOR } from "@/lib/words";
import { Button } from "@/components/ui";
import styles from "./add.module.css";

/**
 * /upload for a signed-in person who cannot make manga yet: one title, one sentence of why nothing is here, and the way back.
 * It holds no upload control of any kind.
 */
export function MakeSoon() {
  return (
    <main id="main" className={styles.soon}>
      <h1 className={styles.h1}>{VISITOR.soon}</h1>
      <Button href="/" variant="secondary" size="lg">
        {VISITOR.backToShelf}
      </Button>
    </main>
  );
}
