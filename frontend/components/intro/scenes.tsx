import type { ReactNode } from "react";
import { INTRO } from "@/lib/words";
import page1 from "./art/page-1.webp";
import page3 from "./art/page-3.webp";
import page4 from "./art/page-4.webp";
import page5 from "./art/page-5.webp";
import styles from "./film.module.css";

/** Where a scene is in the film: not come yet, on now, or done. The motion is CSS on this mark; the resting style of "now" and "done" is the finished picture. */
export type Play = "none" | "now" | "done";

export const PICTURES = [page1, page3, page4, page5].map((picture) => picture.src);
export const SCENES = [0, 1, 2, 3, 4];

export function Scene({ nth, play, children }: { nth: number; play: Play; children: ReactNode }) {
  return (
    <div className={styles.scene} data-play={play}>
      {play === "none" ? null : nth < 4 ? (
        <p aria-hidden="true">{INTRO.lines[nth]}</p>
      ) : (
        <>
          <p aria-hidden="true">{INTRO.turn}</p>
          <ol aria-hidden="true">
            {INTRO.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          {children}
        </>
      )}
    </div>
  );
}
