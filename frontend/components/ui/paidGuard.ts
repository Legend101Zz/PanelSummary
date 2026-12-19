/**
 * The press guard of the book page's paid buttons (a press starts a model run that costs money). A paid button can appear,
 * or move, under a finger that was aiming at something else; a press is taken only when it began on the button itself at
 * least PAID_GUARD_MS after the button last appeared, moved or changed size. A refused press shows "Press again to ...";
 * the next press 400 ms after that line is taken (bare or not), so nobody is locked out. The shelf's pick-up dialog has its
 * own guard (components/shelf/pickup.ts); this one is generic, with its own clock: when the button last settled.
 * Pure: no DOM, no React. The browser side is in PaidButton.tsx.
 */

/** A press is taken only when it began at least this long after the button settled (and after a "Press again" line). */
export const PAID_GUARD_MS = 400;
/** A press mark (pointerdown or a fresh Enter / Space on the button) counts for this long; an older one is a bare click. */
export const PAID_MARK_MS = 1000;
/** The "Press again" line clears after this long (or when a press is taken, or the button goes away). */
export const PAID_LINE_MS = 6000;

/** A box in px, in document coordinates: the viewport box plus the page's scroll, so scrolling the page is not a move. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A button's clock: since when (performance.now()) it has had this box. */
export interface Settled {
  at: number;
  box: Box;
}

/**
 * The verdict on a click of a paid button.
 * - `settledAt`: when the button last appeared, moved or changed size (null: it is not on the page).
 * - `startedAt`: when the press began on the button (its own pointerdown, or its own fresh Enter / Space); null when no
 *   press began on it (a synthetic click, a touch that began on another control, some screen readers). A mark older than
 *   PAID_MARK_MS counts as none.
 * - `lineAt`: when the "Press again" line appeared (null: not shown).
 * With no line, the press is taken only when it began on the button at least PAID_GUARD_MS after the button settled; else
 * it is refused and the line appears now. With the line, a press is judged by when it began (a bare click: its click
 * time): it is taken PAID_GUARD_MS after the line and after the button settled, bare or not; else it is refused and the
 * line keeps its time. So a stray tap is refused, a double tap across the window is refused twice, and the next press is
 * taken: "Press again" is true.
 */
export function paidPress(now: number, settledAt: number | null, startedAt: number | null, lineAt: number | null): { accept: boolean; lineAt: number | null } {
  const fresh = startedAt !== null && now - startedAt <= PAID_MARK_MS ? startedAt : null;
  if (lineAt !== null) {
    const at = fresh ?? now;
    const ok = at - lineAt >= PAID_GUARD_MS && settledAt !== null && at - settledAt >= PAID_GUARD_MS;
    return ok ? { accept: true, lineAt: null } : { accept: false, lineAt };
  }
  if (fresh !== null && settledAt !== null && fresh - settledAt >= PAID_GUARD_MS) return { accept: true, lineAt: null };
  return { accept: false, lineAt: now };
}

const SAME = 0.5;

/**
 * The button's clock after a new measure. Not on the page (null box): no clock. The first box starts the clock. The same
 * box (within half a pixel on every side) keeps it: the same object comes back, so the caller can tell that nothing
 * changed. Any other box (moved, or a new size) starts it again now. The box kept is the one the clock started with, so
 * small moves add up.
 */
export function nextSettledAt(prev: Settled | null, box: Box | null, now: number): Settled | null {
  if (!box) return null;
  if (!prev) return { at: now, box };
  const p = prev.box;
  const same =
    Math.abs(p.x - box.x) <= SAME &&
    Math.abs(p.y - box.y) <= SAME &&
    Math.abs(p.x + p.w - (box.x + box.w)) <= SAME &&
    Math.abs(p.y + p.h - (box.y + box.h)) <= SAME;
  return same ? prev : { at: now, box };
}

/** A held key: a repeated Enter or Space keydown. Swallowed, so a held key never presses a paid button again and again. */
export function isHeldKey(e: { key: string; repeat: boolean }): boolean {
  return e.repeat && (e.key === "Enter" || e.key === " ");
}

/**
 * The translation of a computed `transform` (getComputedStyle(el).transform). The kit's pressed look moves a button by its
 * shadow (`translate(4px, 4px)`, 3 px small) while it is held: that is the press itself, not a move, so the sampler takes it
 * back out. Only a pure translation is read; anything else (a scale, a turn) gives nothing back and so counts as a move.
 */
export function translateOf(transform: string): { x: number; y: number } {
  const m = /^matrix\(([^)]*)\)$/.exec(transform.trim());
  if (!m) return { x: 0, y: 0 };
  const v = m[1].split(",").map((s) => Number(s.trim()));
  if (v.length !== 6 || v.some((n) => !Number.isFinite(n))) return { x: 0, y: 0 };
  const [a, b, c, d, e, f] = v;
  return a === 1 && b === 0 && c === 0 && d === 1 ? { x: e, y: f } : { x: 0, y: 0 };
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
  /** The button's box in the viewport now (getBoundingClientRect, minus its pressed look), or null when it is not on the page. */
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
 * box (one layout pass), and feeds nextSettledAt; a button hears only when its clock changes (a box that stays put costs a
 * read, never a re-render). Every button is read every frame, on screen or not: a button that comes on screen by
 * scrolling keeps its clock.
 * When the tab is hidden the loop stops. When it is visible again, every clock starts again: a hidden tab's layout may
 * have changed while no frame ran (a poll on return, a resize), and the sampler cannot know what moved.
 */
export function createSampler(host: SamplerHost): Sampler {
  const clocks = new Map<Watched, Settled | null>();
  let frameId: number | null = null;
  let unlisten: (() => void) | null = null;
  const cost: SamplerCost = { frames: 0, buttons: 0, lastMs: 0, maxMs: 0, totalMs: 0 };

  function boxOf(w: Watched, scroll: { x: number; y: number }): Box | null {
    const r = w.rect();
    return r ? { x: r.left + scroll.x, y: r.top + scroll.y, w: r.width, h: r.height } : null;
  }

  /** Feed one button's box to its clock; tell it when the clock changed. `fresh`: forget the old clock first. */
  function measure(w: Watched, now: number, scroll: { x: number; y: number }, fresh = false) {
    const before = clocks.get(w) ?? null;
    const after = nextSettledAt(fresh ? null : before, boxOf(w, scroll), now);
    if (after === before) return;
    clocks.set(w, after);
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
