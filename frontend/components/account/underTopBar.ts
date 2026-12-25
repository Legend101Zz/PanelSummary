import { useEffect, useState } from "react";

/** Space between the top bar and the notice, and the top used until the bar has been measured. */
const GAP = 12;
const FALLBACK_TOP = 68 + GAP;

/**
 * Where a notice of the reader stands: just under the top bar, wherever it ends (the reader's bar is 68 px, or two rows on a phone; the PDF viewer's is 56 px).
 * Measured when the notice appears, again when the window changes size and once more shortly after (the bar may still be loading).
 */
export function useUnderTopBar(on: boolean): number {
  const [top, setTop] = useState(FALLBACK_TOP);
  useEffect(() => {
    if (!on) return;
    const measure = () => {
      const bar = document.querySelector("header");
      if (bar) setTop(Math.round(bar.getBoundingClientRect().bottom) + GAP);
    };
    measure();
    const later = [window.setTimeout(measure, 300), window.setTimeout(measure, 1500)];
    window.addEventListener("resize", measure);
    return () => {
      later.forEach((t) => window.clearTimeout(t));
      window.removeEventListener("resize", measure);
    };
  }, [on]);
  return top;
}
