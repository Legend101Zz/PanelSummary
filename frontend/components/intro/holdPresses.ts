/** So long takes something that has just come under a finger no press. */
const SETTLE_MS = 400;
const KINDS = ["pointerdown", "mousedown", "click"] as const;

/**
 * For the film and the paper before it: a press is for what stood there when it was meant. After `changed()` something else stands under the finger, and a press
 * that began before that, or in the `after` ms that follow, reaches nothing: no click, no focus. Each of them starts that time anew, for whoever taps fast
 * goes on tapping. Before `changed()` no press counts at all.
 *
 * A key gets through, and so does a screen reader that presses (`detail` 0): they know what they press. `on`: only presses there are held. It is heard on the
 * window, before the page: the feed listens on the document, and takes a press on a link for leaving. It ends by itself with the first press that counts.
 */
export function holdPresses({ after = SETTLE_MS, on = () => true }: { after?: number; on?: (at: Element) => boolean } = {}): { changed: () => void; stop: () => void } {
  /** A press counts when it began after this. (By the clock of the page: the one on the event is not to be trusted, Playwright's WebKit has a wrong one.) */
  let from = Infinity;
  /** When the press that is on its way began. */
  let began: number | null = null;
  const changed = () => void (from = performance.now() + after);
  const stop = () => KINDS.forEach((kind) => window.removeEventListener(kind, hear, true));
  function hear(e: MouseEvent) {
    const down = e.type === "pointerdown";
    if (down) began = performance.now();
    else if (e.detail === 0) return;
    if ((began ?? performance.now()) > from) return stop();
    if (down) return;
    if (e.type === "click") began = null;
    if (!on(e.target as Element)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === "click" && from < Infinity) changed();
  }
  KINDS.forEach((kind) => window.addEventListener(kind, hear, true));
  return { changed, stop };
}
