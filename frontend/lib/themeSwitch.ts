// The theme switch of the night lamp: how the page changes theme, apart from what the theme is (./theme.ts).
// With View Transitions the new theme grows from a point as a circle (the CSS in globals.css does the drawing).
// Without them the page fades for 200 ms. With reduced motion nothing animates.
// Whatever happens, the theme ends up applied and the page is not left marked busy.

export type Origin = { x: number; y: number };
export type SwitchMode = "reveal" | "fade" | "instant";

/** How long the fade lasts where the browser has no View Transitions. Matches the CSS. */
export const FADE_MS = 200;

export interface SwitchDoc {
  documentElement: HTMLElement;
  startViewTransition?: (update: () => void) => { finished: Promise<unknown>; ready?: Promise<unknown>; updateCallbackDone?: Promise<unknown> };
}

export function switchMode(doc: Pick<SwitchDoc, "startViewTransition">, reducedMotion: boolean): SwitchMode {
  if (reducedMotion) return "instant";
  return doc.startViewTransition ? "reveal" : "fade";
}

/** The middle of the bulb's box. */
export function bulbCentre(rect: { left: number; top: number; width: number; height: number }): Origin {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** How far the circle must grow to cover the window: the distance to the farthest corner, rounded up. */
export function revealRadius(origin: Origin, view: { width: number; height: number }): number {
  const dx = Math.max(origin.x, view.width - origin.x);
  const dy = Math.max(origin.y, view.height - origin.y);
  return Math.ceil(Math.hypot(dx, dy));
}

// Documents with a switch under way. A second click while one runs is ignored.
const busy = new WeakSet<object>();

const VARS = ["--reveal-x", "--reveal-y", "--reveal-r"] as const;

export function switchTheme(o: {
  apply: () => void;
  origin: Origin;
  view: { width: number; height: number };
  doc: SwitchDoc;
  reducedMotion: boolean;
}): SwitchMode | null {
  const { doc } = o;
  if (busy.has(doc)) return null;
  const mode = switchMode(doc, o.reducedMotion);
  if (mode === "instant") {
    o.apply();
    return mode;
  }

  const root = doc.documentElement;
  busy.add(doc);
  root.setAttribute("data-theme-switch", mode);
  const clear = () => {
    busy.delete(doc);
    root.removeAttribute("data-theme-switch");
    for (const v of VARS) root.style.removeProperty(v);
  };

  // apply runs once, whichever way the transition goes.
  let applied = false;
  const applyOnce = () => {
    if (applied) return;
    applied = true;
    o.apply();
  };

  if (mode === "fade") {
    try {
      applyOnce();
    } catch (e) {
      clear();
      throw e;
    }
    setTimeout(clear, FADE_MS);
    return mode;
  }

  root.style.setProperty("--reveal-x", `${o.origin.x}px`);
  root.style.setProperty("--reveal-y", `${o.origin.y}px`);
  root.style.setProperty("--reveal-r", `${revealRadius(o.origin, o.view)}px`);
  let transition: ReturnType<NonNullable<SwitchDoc["startViewTransition"]>>;
  try {
    transition = doc.startViewTransition!(() => {
      // the browser turns a throw here into a rejected promise that nobody reads: say it once, then let it skip the transition
      try {
        applyOnce();
      } catch (e) {
        console.error("The theme could not be changed:", e);
        throw e;
      }
    });
  } catch {
    // The browser refused to start one: change the theme without it.
    clear();
    applyOnce();
    return "instant";
  }
  // A skipped transition (a hidden tab, a second transition) rejects these. Nobody else reads them.
  const quiet = (p?: Promise<unknown>) => void p?.catch(() => undefined);
  quiet(transition.ready);
  quiet(transition.updateCallbackDone);
  Promise.resolve(transition.finished).then(
    () => clear(),
    () => {
      clear();
      try {
        applyOnce();
      } catch {
        /* the theme could not be applied; nothing more to do here */
      }
    },
  );
  return mode;
}
