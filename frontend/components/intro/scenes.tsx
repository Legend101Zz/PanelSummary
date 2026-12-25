import type { CSSProperties, ReactNode } from "react";
import { cx, motifs } from "@/components/ui";
import { INTRO } from "@/lib/words";
import page1 from "./art/page-1.webp";
import page3 from "./art/page-3.webp";
import page4 from "./art/page-4.webp";
import page5 from "./art/page-5.webp";
import styles from "./film.module.css";

/** Where a scene is in the film: not come yet, on now, or done. The motion is CSS on this mark; the resting style of "now" and "done" is the finished picture. */
export type Play = "none" | "now" | "done";

export const PICTURES = [page1, page3, page4, page5].map((picture) => picture.src);
const [PAGE_1, PAGE_3, PAGE_4, PAGE_5] = PICTURES;

/** The book of scene 1; the words that fly in scene 2 are the first ones of its story, and the pages are finished pages of it. */
const BOOK = "The Happy Prince";
/** Each word with its place, tilt and size: on the high picture [x, y, degrees, times], then on the broad one. The later in the sentence, the nearer. */
const WORDS: [string, number[], number[]][] = [
  ["High above the city", [39, 339, -12, 0.85], [177, 208, -14, 0.8]],
  ["on a tall column", [214, 356, 9, 0.8], [532, 197, 9, 0.75]],
  ["stood the statue", [148, 289, -5, 0.95], [266, 155, -6, 1]],
  ["of the Happy Prince", [156, 231, 7, 1.05], [461, 162, 8, 1.05]],
  ["He was gilded", [23, 238, -13, 1.05], [80, 136, -12, 1.1]],
  ["all over", [265, 183, 12, 1.15], [710, 155, 14, 1.1]],
  ["with thin leaves", [35, 162, -6, 1.3], [355, 98, 3, 1.25]],
  ["of fine gold", [187, 116, 8, 1.3], [133, 72, -9, 1.3]],
  ["two bright sapphires", [19, 61, -5, 1.45], [390, 30, 4, 1.45]],
  ["a large red ruby", [140, 19, 4, 1.35], [646, 80, 10, 1.1]],
];
const placed = ([x, y, tilt, times]: number[], of: "high" | "broad") => ({ [`--${of}-x`]: x, [`--${of}-y`]: y, [`--${of}-tilt`]: `${tilt}deg`, [`--${of}-times`]: times });

/** What each of the first four scenes shows. Every place and size is in film.module.css. */
const DRAWN: ReactNode[] = [
  <>
    <div className={styles.pdf}>
      <b>{BOOK}</b>
      {Array.from({ length: 10 }, (_, i) => (
        <i key={i} />
      ))}
      <span className={styles.tag}>PDF</span>
    </div>
    <svg viewBox="0 0 200 40" className={styles.impact}>
      <path d="M5 30 L30 14 M25 36 L52 24 M195 30 L168 12 M172 37 L148 25" />
    </svg>
    <span className={styles.sfx}>THUD!</span>
  </>,
  <>
    {WORDS.map(([text, high, broad], i) => (
      <span key={text} className={styles.word} style={{ "--nth": i, ...placed(high, "high"), ...placed(broad, "broad") } as CSSProperties}>
        {text}
      </span>
    ))}
    <svg viewBox="0 0 300 130" className={styles.open}>
      <path d="M150 40 C110 14 50 14 12 30 L12 112 C52 96 112 98 150 122Z" />
      <path d="M150 40 C190 14 250 14 288 30 L288 112 C248 96 188 98 150 122Z" />
      {[48, 62, 76].map((y) => (
        <path key={y} className={styles.text} d={`M30 ${y} Q80 ${y - 10} 132 ${y + 8}M168 ${y + 8} Q220 ${y - 10} 270 ${y}`} />
      ))}
    </svg>
    <span className={styles.sfx}>FWOOSH</span>
  </>,
  <>
    <div className={styles.page}>
      {/* the first panel is done, the second one is on the pen, the third one is still a pencil drawing */}
      <Page src={PAGE_1} className={styles.first} />
      <Page src={PAGE_1} className={styles.pencil} />
      <Page src={PAGE_1} className={styles.second} />
      <svg viewBox="0 0 1000 1500" className={styles.frames}>
        {/* one line for each way of the nib round the panel */}
        <line x1="40" y1="679" x2="539" y2="679" />
        <line x1="539" y1="679" x2="539" y2="1460" />
        <line x1="40" y1="1460" x2="539" y2="1460" />
        <line x1="40" y1="679" x2="40" y2="1460" />
        <path d="M551 679H960V1460H551Z" className={styles.next} />
      </svg>
      <svg viewBox="0 0 120 260" className={styles.pen}>
        <path d="M38 118 L82 118 L92 6 L28 6Z" className={styles.barrel} />
        <path d="M34 118h52v22H34z" className={styles.ring} />
        <path d="M36 140 L84 140 L76 190 L60 252 L44 190Z" />
        <path d="M60 246V196" />
        <circle cx="60" cy="190" r="6" className={styles.ring} />
      </svg>
    </div>
    <span className={styles.sfx}>SCRITCH</span>
  </>,
  <>
    {[PAGE_5, PAGE_4, PAGE_3].map((src) => (
      <div key={src} className={styles.page}>
        <Page src={src} />
      </div>
    ))}
    <span className={styles.sfx}>
      <b>FLIP</b> <b>FLIP</b>
    </span>
  </>,
];

/** `ready()` has it decoded; "sync" has it drawn together with what stands around it. */
function Page({ src, className }: { src: string; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" decoding="sync" draggable={false} className={className} />;
}

/** The panels of the wide page: the corners of each, clockwise from the top left, in % of the board. Its scene comes from the left edge (`--panel-from`). */
const PANELS = [
  [[2.2, 0], [38, 0], [35, 48], [2.2, 48]],
  [[39.2, 0], [97.8, 0], [97.8, 48], [36.2, 48]],
  [[2.2, 50.3], [34.4, 50.3], [37.4, 100], [2.2, 100]],
  [[35.6, 50.3], [66.6, 50.3], [64.6, 100], [38.6, 100]],
  [[67.8, 50.3], [97.8, 50.3], [97.8, 100], [65.8, 100]],
].map((corners) => {
  const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis]));
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - top];
  const inside = corners.map(([x, y]) => [((x - left) / width) * 100, ((y - top) / height) * 100].map((n) => +n.toFixed(2)));
  const [topLeft, , , lowLeft] = inside;
  const polygon = (list: number[][]) => `polygon(${list.map(([x, y]) => `${x}% ${y}%`).join()})`;
  return {
    points: inside.map((corner) => corner.join()).join(" "),
    style: { "--panel-left": `${left}%`, "--panel-top": `${top}%`, "--panel-width": `${width}%`, "--panel-height": `${height}%`, "--panel-cut": polygon(inside), "--panel-from": polygon([topLeft, topLeft, lowLeft, lowLeft]) } as CSSProperties,
  };
});
const NAMES = [styles.drop, styles.fly, styles.draw, styles.turn, styles.yours];

export const SCENES = PANELS.map((_, i) => i);

/** One scene of the film, from 0: a panel of the wide page, or the whole screen. `children` are the buttons, which the last one has. */
export function Scene({ nth, play, children }: { nth: number; play: Play; children: ReactNode }) {
  const { points, style } = PANELS[nth];
  const toned = nth !== 1 && nth !== 3;
  return (
    <div className={cx(styles.scene, NAMES[nth])} data-play={play} style={style}>
      {play === "none" ? null : (
        <div className={styles.panel}>
          <div className={cx(styles.back, toned && motifs.tone)} aria-hidden="true">
            {nth === 2 ? null : <i className={styles.burst} />}
          </div>
          {nth < DRAWN.length ? (
            <div className={styles.view} aria-hidden="true">
              <p className={styles.line}>{INTRO.lines[nth]}</p>
              <div className={styles.picture}>
                <div className={styles.frame}>{DRAWN[nth]}</div>
              </div>
            </div>
          ) : (
            <div className={styles.view}>
              <p aria-hidden="true" className={styles.title}>
                {INTRO.turn}
              </p>
              <ol aria-hidden="true" className={styles.steps}>
                {INTRO.steps.map((step, i) => (
                  <li key={step}>
                    <b>{i + 1}</b>
                    {step}
                  </li>
                ))}
              </ol>
              <div className={styles.actions}>{children}</div>
            </div>
          )}
        </div>
      )}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className={styles.edge}>
        <polygon points={points} vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
