/**
 * The press guard of the book page's paid buttons (a press starts a model run that costs money). A paid button can appear,
 * or move, under a finger that was aiming at something else; a press is taken only when it began on the button itself at
 * least PAID_GUARD_MS after the button last appeared, moved or changed size. A refused press shows "Press again to ..." for
 * 6 s from the refusal, and the guard remembers the refusal until a press is taken: the next press 400 ms after the
 * refusal, on a settled button, is taken (line still shown or not); a bare click only if the button has not moved since the
 * refusal (else that click is the refusal remembered now, and the line shows 6 s from it), so nobody is locked out. The
 * shelf's pick-up dialog has its own guard (components/shelf/pickup.ts); this one is generic, with its own clock: when the
 * button last settled.
 * Pure: no DOM, no React. The browser side is in PaidButton.tsx.
 */

/** A press is taken only when it began at least this long after the button settled (and after a refused press). */
export const PAID_GUARD_MS = 400;
/** A press mark (pointerdown or a fresh Enter / Space on the button) counts for this long; an older one is a bare click. */
export const PAID_MARK_MS = 1000;
/** The "Press again" line shows this long (or until a press is taken, or the button goes away); the refusal is remembered. */
export const PAID_LINE_MS = 6000;

/** A box in px. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * A button's two boxes: in the viewport (getBoundingClientRect), and in the document (the same plus the page's scroll).
 * A scroll moves one of them only: the viewport box of a button in the page's flow, the document box of a fixed button (or
 * a sticky one while it is stuck). A layout shift moves both. A browser's scroll anchoring (the page shifts and the browser
 * scrolls to make up for it) moves the document box only: under a finger nothing moved.
 */
export interface Boxes {
  view: Box;
  doc: Box;
}

/** A button's clock: since when (performance.now()) it has not moved, and the boxes it is measured against. */
export interface Settled {
  at: number;
  view: Box;
  doc: Box;
}

/**
 * The verdict on a click of a paid button.
 * - `settledAt`: when the button last appeared, moved or changed size (null: it is not on the page).
 * - `startedAt`: when the press began on the button (its own pointerdown, or its own fresh Enter / Space); null when no
 *   press began on it (a synthetic click, a touch that began on another control, some screen readers). A mark older than
 *   PAID_MARK_MS counts as none.
 * - `lineAt`: when a press was refused, remembered until a press is taken (null: none). Its "Press again" line shows 6 s;
 *   the memory outlives the line, so a person who presses again later is not refused for ever.
 * With no refusal remembered, the press is taken only when it began on the button at least PAID_GUARD_MS after the button
 * settled; else it is refused and remembered now. With a refusal remembered:
 * - a press that began on the button is judged when it began: taken PAID_GUARD_MS after the refusal and after the button
 *   settled, however long ago the refusal was; else refused, and the refusal keeps its time;
 * - a bare click (judged when it comes) is taken PAID_GUARD_MS after the refusal and after the button settled, and only if
 *   the button has not moved since the refusal (settled at or before it), however long ago the refusal was. A stray touch
 *   can arrive as a bare click (a click goes where the finger lifts), so an old refusal never vouches for a button that
 *   moved since. A bare click refused because the button moved since is the refusal remembered now, so the next bare click
 *   on the still button, PAID_GUARD_MS later, is taken; any other refusal keeps the time.
 * So a stray tap is refused, a double tap across the window is refused twice, the next press is taken ("Press again" is
 * true), a press that begins less than PAID_GUARD_MS after the button moved is always refused, and a still button takes a
 * bare click within two bare clicks PAID_GUARD_MS apart.
 */
export function paidPress(now: number, settledAt: number | null, startedAt: number | null, lineAt: number | null): { accept: boolean; lineAt: number | null } {
  const fresh = startedAt !== null && now - startedAt <= PAID_MARK_MS ? startedAt : null;
  if (lineAt !== null) {
    const at = fresh ?? now;
    const ok = at - lineAt >= PAID_GUARD_MS && settledAt !== null && at - settledAt >= PAID_GUARD_MS;
    if (fresh !== null) return ok ? { accept: true, lineAt: null } : { accept: false, lineAt };
    const movedSince = settledAt !== null && settledAt > lineAt;
    if (movedSince) return { accept: false, lineAt: now };
    return ok ? { accept: true, lineAt: null } : { accept: false, lineAt };
  }
  if (fresh !== null && settledAt !== null && fresh - settledAt >= PAID_GUARD_MS) return { accept: true, lineAt: null };
  return { accept: false, lineAt: now };
}

const SAME = 0.5;

/** Every side within half a pixel. */
function sameBox(a: Box, b: Box): boolean {
  return (
    Math.abs(a.x - b.x) <= SAME &&
    Math.abs(a.y - b.y) <= SAME &&
    Math.abs(a.x + a.w - (b.x + b.w)) <= SAME &&
    Math.abs(a.y + a.h - (b.y + b.h)) <= SAME
  );
}

/**
 * The button's clock after a new measure. Not on the page (null): no clock. The first boxes start the clock. The button has
 * MOVED only when its size changed, or BOTH its viewport box and its document box changed (more than half a pixel on a
 * side): then the clock starts again now. Only one of them changed: a scroll, the clock is kept, and the one that changed is
 * followed (the other stays as it was, so small moves add up). Nothing changed: the same object comes back, so the caller
 * can tell that nothing changed.
 * One frame is a move although nothing moved under a finger: the frame that crosses the point where a sticky button lets
 * go (its document box moved, then its viewport box, within one frame), and a phone's address bar that comes or goes
 * (the screen changes height, so a fixed bar moves on it). Both cost one "Press again", never a press taken too soon.
 */
export function nextSettledAt(prev: Settled | null, boxes: Boxes | null, now: number): Settled | null {
  if (!boxes) return null;
  if (!prev) return { at: now, view: boxes.view, doc: boxes.doc };
  const sized = Math.abs(prev.view.w - boxes.view.w) > SAME || Math.abs(prev.view.h - boxes.view.h) > SAME;
  const viewSame = sameBox(prev.view, boxes.view);
  const docSame = sameBox(prev.doc, boxes.doc);
  if (sized || (!viewSame && !docSame)) return { at: now, view: boxes.view, doc: boxes.doc };
  if (viewSame && docSame) return prev;
  return { at: prev.at, view: viewSame ? prev.view : boxes.view, doc: docSame ? prev.doc : boxes.doc };
}

/** A held key: a repeated Enter or Space keydown. Swallowed, so a held key never presses a paid button again and again. */
export function isHeldKey(e: { key: string; repeat: boolean }): boolean {
  return e.repeat && (e.key === "Enter" || e.key === " ");
}

/**
 * The translation of a computed `transform` (getComputedStyle(el).transform). The kit's pressed look moves a button by its
 * shadow (`translate(4px, 4px)`, 3 px small) while it is held, and eases it back over --app-press (70 ms) when it is let go:
 * that is the press itself, not a move. Only a pure translation is read; anything else (a scale, a turn) gives nothing back
 * and so counts as a move. Whether a translation is the press is `layoutBox`'s call, not this function's.
 */
export function translateOf(transform: string): { x: number; y: number } {
  const m = /^matrix\(([^)]*)\)$/.exec(transform.trim());
  if (!m) return { x: 0, y: 0 };
  const v = m[1].split(",").map((s) => Number(s.trim()));
  if (v.length !== 6 || v.some((n) => !Number.isFinite(n))) return { x: 0, y: 0 };
  const [a, b, c, d, e, f] = v;
  return a === 1 && b === 0 && c === 0 && d === 1 ? { x: e, y: f } : { x: 0, y: 0 };
}

/** The most the kit's press moves a button, in px on each axis (Button.module.css: translate 4 px, 3 px small). */
const PRESS_MAX = 4;
/** Both axes of the press ease together; this much is allowed between them for the rounding of a computed value. */
const PRESS_AXES = 0.01;

/**
 * A button's box without its pressed look: `rect` is getBoundingClientRect, `transform` is the button's own computed
 * transform. It takes away only what the kit's press can make: a pure translation with x equal to y, from 0 to 4 px (a value
 * in the middle of the ease, going in or out, meets this too). Anything else is left in the box, so a slide of the button's
 * own transform (an entrance, a FLIP, a translateY) is seen as a move, and the 400 ms guard holds for it. The box comes back
 * as a plain object with all four fields (the size too), whatever `rect` is.
 */
export function layoutBox(
  rect: { left: number; top: number; width: number; height: number },
  transform: string,
): { left: number; top: number; width: number; height: number } {
  const t = translateOf(transform);
  const press = Math.abs(t.x - t.y) <= PRESS_AXES && t.x >= 0 && t.x <= PRESS_MAX + PRESS_AXES;
  const [dx, dy] = press ? [t.x, t.y] : [0, 0];
  // named fields, not a spread: a DOMRect keeps left, top, width and height as getters on its prototype, and a spread copies none of them
  return { left: rect.left - dx, top: rect.top - dy, width: rect.width, height: rect.height };
}

/**
 * Where the line goes, from its container's computed display and flex-direction: in a row of buttons it goes after the
 * whole row ("end": CSS order), so no button beside the paid one moves; in a column or a block, directly under the button.
 */
export function linePlace(display: string, flexDirection: string): "end" | "under" {
  return (display === "flex" || display === "inline-flex") && flexDirection.startsWith("row") ? "end" : "under";
}

// ---- the one shared sampler ----------------------------------------------------------------------------------------

/** What the sampler needs from the browser (PaidButton.tsx passes the real one; the tests a stand-in). */
export interface SamplerHost {
  /** performance.now() */
  now(): number;
  /** requestAnimationFrame / cancelAnimationFrame */
  frame(run: () => void): number;
  cancel(id: number): void;
  /** document.visibilityState === "visible" */
  visible(): boolean;
  /** The page's scroll offsets (scrollX, scrollY). */
  scroll(): { x: number; y: number };
  /** Listen for visibilitychange; returns the undo. */
  onVisibility(run: () => void): () => void;
}

/** A button the sampler watches. */
export interface Watched {
  /** The button's box in the viewport now (getBoundingClientRect, minus the press only: see `layoutBox`), or null when it is not on the page. */
  rect(): { left: number; top: number; width: number; height: number } | null;
  /** Its clock changed: since when it has had the box it has now (null: it is not on the page). */
  settle(at: number | null): void;
}

export interface SamplerCost {
  /** Frames measured so far. */
  frames: number;
  /** Buttons measured in the last frame. */
  buttons: number;
  /** The last frame's loop, the most expensive one, and all of them together, in ms. */
  lastMs: number;
  maxMs: number;
  totalMs: number;
}

export interface Sampler {
  /** Watch a button: it is measured at once (its clock starts when it appears), then every frame. Returns the undo. */
  watch(w: Watched): () => void;
  /** Measure one button now (a press begins on it, or is judged): its clock as of `now` (null: not watched or not on the page). */
  sample(w: Watched, now: number): number | null;
  running(): boolean;
  cost(): SamplerCost;
}

/**
 * ONE sampler for every paid button on the page: a set of watched buttons and one requestAnimationFrame loop that runs only
 * while at least one is watched and the tab is visible. Each frame it reads the scroll offsets once and every button's
 * viewport box (one layout pass), makes the document box from the two, and feeds nextSettledAt; a button hears only when
 * its clock changes (a scroll, or a box that stays put, costs a read, never a re-render). Every button is read every frame,
 * on screen or not: a button that comes on screen by scrolling keeps its clock.
 * When the tab is hidden the loop stops. When it is visible again, every clock starts again: a hidden tab's layout may
 * have changed while no frame ran (a poll on return, a resize), and the sampler cannot know what moved.
 */
export function createSampler(host: SamplerHost): Sampler {
  const clocks = new Map<Watched, Settled | null>();
  let frameId: number | null = null;
  let unlisten: (() => void) | null = null;
  const cost: SamplerCost = { frames: 0, buttons: 0, lastMs: 0, maxMs: 0, totalMs: 0 };

  function boxesOf(w: Watched, scroll: { x: number; y: number }): Boxes | null {
    const r = w.rect();
    if (!r) return null;
    return {
      view: { x: r.left, y: r.top, w: r.width, h: r.height },
      doc: { x: r.left + scroll.x, y: r.top + scroll.y, w: r.width, h: r.height },
    };
  }

  /** Feed one button's boxes to its clock; tell it only when the clock changed. `fresh`: forget the old clock first. */
  function measure(w: Watched, now: number, scroll: { x: number; y: number }, fresh = false) {
    const before = clocks.get(w) ?? null;
    const after = nextSettledAt(fresh ? null : before, boxesOf(w, scroll), now);
    if (after === before) return;
    clocks.set(w, after);
    // a scroll keeps the clock (new boxes, the same time): nothing to tell
    if (before && after && before.at === after.at) return;
    w.settle(after ? after.at : null);
  }

  function tick() {
    frameId = null;
    if (clocks.size === 0 || !host.visible()) return;
    const t0 = host.now();
    const scroll = host.scroll();
    for (const w of [...clocks.keys()]) if (clocks.has(w)) measure(w, t0, scroll);
    const ms = host.now() - t0;
    cost.frames++;
    cost.buttons = clocks.size;
    cost.lastMs = ms;
    cost.maxMs = Math.max(cost.maxMs, ms);
    cost.totalMs += ms;
    if (frameId === null && clocks.size > 0) frameId = host.frame(tick);
  }

  function start() {
    if (frameId === null && clocks.size > 0 && host.visible()) frameId = host.frame(tick);
  }

  function stop() {
    if (frameId !== null) host.cancel(frameId);
    frameId = null;
  }

  function onVisibility() {
    if (!host.visible()) {
      stop();
      return;
    }
    // back on view: every clock starts again now (see above)
    const now = host.now();
    const scroll = host.scroll();
    for (const w of [...clocks.keys()]) if (clocks.has(w)) measure(w, now, scroll, true);
    start();
  }

  return {
    watch(w) {
      clocks.set(w, null);
      measure(w, host.now(), host.scroll());
      if (!unlisten) unlisten = host.onVisibility(onVisibility);
      start();
      return () => {
        clocks.delete(w);
        if (clocks.size > 0) return;
        stop();
        unlisten?.();
        unlisten = null;
      };
    },
    sample(w, now) {
      if (!clocks.has(w)) return null;
      measure(w, now, host.scroll());
      return clocks.get(w)?.at ?? null;
    },
    running: () => frameId !== null,
    cost: () => ({ ...cost }),
  };
}

// ---- the gate: what one button does with a press -------------------------------------------------------------------

/** What the gate needs from its button: a timer for the line, and the line itself. */
export interface GateHost {
  /** setTimeout / clearTimeout */
  later(run: () => void, ms: number): unknown;
  clear(id: unknown): void;
  /** Show (true) or hide (false) the "Press again" line. */
  line(shown: boolean): void;
  /** The line shows and a new refusal set its time: say the line again, so assistive technology hears that refusal. */
  sayAgain(): void;
}

export interface Gate {
  /** A click on the button, with its clock and the press that began it: taken (true), or refused (false: nothing is sent). */
  press(now: number, settledAt: number | null, startedAt: number | null): boolean;
  /** The button is not on the page: its line goes; the refusal is remembered. */
  away(): void;
  /** The button unmounts: its timer and its memory go, and the line is not touched any more. */
  dispose(): void;
  /** When a press was refused, remembered until a press is taken (null: none). */
  refusedAt(): number | null;
  /** The line shows. */
  shown(): boolean;
}

/**
 * One paid button's gate: paidPress with the button's remembered refusal, and its line. A refused press shows the line for
 * PAID_LINE_MS from the refusal that set the remembered time. A press refused while the line shows either keeps that time
 * (too soon after it, or the button still settling: the line, its timer and its words stay as they are) or sets a new one
 * (a bare click after the button moved since the remembered refusal): then the line shows PAID_LINE_MS from this refusal,
 * and it is said again (host.sayAgain), so a screen reader hears that this press was refused too. A taken press hides the
 * line at once. When the line goes, the refusal stays: the next press 400 ms after it, on a settled button, is taken however
 * late it comes. Only a taken press (or the button going for good) forgets it.
 */
export function createPaidGate(host: GateHost): Gate {
  let lineAt: number | null = null;
  let timer: unknown = null;
  let shown = false;
  let gone = false;

  function hide() {
    if (timer !== null) host.clear(timer);
    timer = null;
    if (!shown) return;
    shown = false;
    host.line(false);
  }
  /** The line goes PAID_LINE_MS from now (the refusal that set its time): one timer. */
  function clearLater() {
    if (timer !== null) host.clear(timer);
    timer = host.later(() => {
      timer = null;
      hide();
    }, PAID_LINE_MS);
  }

  return {
    press(now, settledAt, startedAt) {
      if (gone) return false;
      const before = lineAt;
      const v = paidPress(now, settledAt, startedAt, lineAt);
      lineAt = v.lineAt;
      if (v.accept) {
        hide();
        return true;
      }
      if (!shown) {
        shown = true;
        host.line(true);
        clearLater();
      } else if (lineAt !== before) {
        // a new refusal while the line shows (the button moved since the remembered one): its 6 s, and the line said again
        clearLater();
        host.sayAgain();
      }
      return false;
    },
    away: hide,
    dispose() {
      gone = true;
      if (timer !== null) host.clear(timer);
      timer = null;
      shown = false;
      lineAt = null;
    },
    refusedAt: () => lineAt,
    shown: () => shown,
  };
}
