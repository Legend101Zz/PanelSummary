import type { ReactNode } from "react";
import { Burst, Starburst, cx, motifs } from "@/components/ui";
import styles from "./state.module.css";

export interface StateScreenProps {
  /** The sound word in the starburst: "HUH?!" for a missing page, "KRAK!" for a crash. Decoration. */
  word: string;
  /** The h1. */
  title: string;
  /** The sentence under it. */
  children: ReactNode;
  /** The buttons. Exactly one of them is the orange main action. */
  actions: ReactNode;
  /** A quiet line under the buttons (14 px). */
  note?: ReactNode;
  /** The crash page: a torn page behind the box. */
  torn?: boolean;
}

/**
 * The page for a page that is not there or that broke (design B: B3NotFound, B3Crash): speed lines, a sky starburst with a
 * sound word, the title in Dela Gothic One, one sentence, the buttons. It is a <main id="main"> and stands inside the app frame.
 * The sound word is decoration; the meaning is in the words.
 */
export function StateScreen({ word, title, children, actions, note, torn = false }: StateScreenProps) {
  return (
    <main id="main" className={styles.main}>
      <div className={styles.box}>
        <span className={styles.anchor} aria-hidden="true">
          <Burst size={1500} className={styles.burst} />
        </span>
        {torn ? <span aria-hidden="true" className={cx(styles.torn, motifs.hatch)} /> : null}
        <Starburst text={word} colour="sky" size={54} width={300} height={190} tilt={-7} className={styles.star} />
        <h1 className={styles.h1}>{title}</h1>
        <p className={styles.text}>{children}</p>
        <div className={styles.actions}>{actions}</div>
        {note ? <p className={styles.soft}>{note}</p> : null}
      </div>
    </main>
  );
}
