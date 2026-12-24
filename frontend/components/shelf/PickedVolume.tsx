"use client";

import { useRouter } from "next/navigation";
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode, Ref } from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CoverSvg, useFirstPage } from "@/components/CoverArt";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  Badge,
  BinIcon,
  BookIcon,
  BookmarkIcon,
  Burst,
  Button,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  NotDrawnIcon,
  Notice,
  PauseIcon,
  PencilIcon,
  RetryIcon,
  UploadIcon,
  cx,
} from "@/components/ui";
import { HiddenNote } from "@/components/book/HiddenNote";
import { KeepPrivate } from "@/components/book/KeepPrivate";
import { anotherModalOpen } from "@/components/account/deleteAccount";
import { sendSave } from "@/components/feed/sendSave";
import { ShareButton, canShare } from "@/components/share/ShareButton";
import { getBook, resumeEdition } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { useRelay } from "@/components/relay/relay";
import { sendWith } from "@/components/relay/sendWith";
import { useNow } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { readPosition } from "@/lib/position";
import { OWN_KEY, SAVE, SAVED_ROW } from "@/lib/words";
import {
  EASE_BACK,
  EASE_OUT,
  actionKey,
  actionsFor,
  againLine,
  coverColour,
  flightPath,
  focusDelay,
  goesOn,
  isHeldActivation,
  nextResumeSince,
  pickupTimings,
  resumeAndOpen,
  resumePress,
  resumeTarget,
  volumeLine,
  type Rect,
  type VolumeAction,
} from "./pickup";
import { gettingReady, pageOneKey, pageOneWanted, spineState, spineWord, stoppedWord, waitsInLine, type ShelfBook } from "./spine";
import { SpineMark, authorLine, surname } from "./Volume";
import { bookView } from "./views";
import shelf from "./shelf.module.css";
import styles from "./pickup.module.css";

// The server render (and the static tests) have no layout: the flight is measured on the client only.
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function prefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

const rectOf = (el: Element): Rect => {
  const b = el.getBoundingClientRect();
  return { l: b.left, t: b.top, w: b.width, h: b.height };
};

/** The spine on the shelf: the element that was picked, or (after a re-render) the volume with this id; null when the book left the shelf. */
function spineOf(id: string, spineEl: HTMLElement): HTMLElement | null {
  if (spineEl.isConnected) return spineEl;
  return document.querySelector<HTMLElement>(`[data-vol="${CSS.escape(id)}"]`);
}

/** The slot the cover flies from and back to: the spine body (the button without its tip). */
const slotOf = (spine: HTMLElement): Element => spine.querySelector("[data-spine]") ?? spine;

/**
 * Hide the page's scroll bar and keep the page still. Returns the undo. Only <html> is locked (it is the viewport's
 * overflow): locking <body> too would make it a scroll container, and the sticky side rail would jump to the page top.
 */
function lockScroll(): () => void {
  const html = document.documentElement;
  const gap = window.innerWidth - html.clientWidth;
  const before = { overflow: html.style.overflow, pad: html.style.paddingRight };
  html.style.overflow = "hidden";
  // a classic scroll bar leaves: pad its width so nothing moves
  if (gap > 0) html.style.paddingRight = `${gap}px`;
  return () => {
    html.style.overflow = before.overflow;
    html.style.paddingRight = before.pad;
  };
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
/** The controls Tab can reach in the dialog, in order (hidden ones, as the phone's Esc hint, are left out). */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("disabled") && el.tabIndex >= 0 && el.getClientRects().length > 0);
}

/**
 * After the volume is put back: focus its spine, or (when a poll took the book off the shelf) the stand's tab stop, or on a
 * shelf that is now empty its first control.
 */
function focusShelf(spine: HTMLElement | null) {
  // the first one that is on the page (the empty shelf has a phone and a desktop button; one is display:none)
  const shown = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector)).find((el) => el.getClientRects().length > 0) ?? null;
  const target =
    (spine?.isConnected ? spine : null) ??
    shown('[data-stand] [data-stop][tabindex="0"]') ??
    shown("[data-stand] [data-stop]") ??
    shown("#main a[href], #main button");
  target?.focus({ preventScroll: true });
}

/** The first action of the dialog (the primary). */
function focusFirstAction(dialog: HTMLElement) {
  dialog.querySelector<HTMLElement>("[data-actions] a[href], [data-actions] button")?.focus({ preventScroll: true });
}

const ACTION_ICON: Record<string, (p: { size?: number }) => ReactNode> = {
  Read: BookIcon,
  "Read page 1": BookIcon,
  "Read the drawn pages": BookIcon,
  "Book page": ArrowRightIcon,
  "See progress": ArrowRightIcon,
  "Review the plan": ArrowRightIcon,
  "Resume drawing": RetryIcon,
  [OWN_KEY.keep]: RetryIcon,
  "Choose another PDF": UploadIcon,
  "Start drawing": PencilIcon,
  [SAVED_ROW.remove]: BinIcon,
};

/** The state badge of B7: an icon, a word and its own shape for each state. */
function StateBadge({ book, className }: { book: ShelfBook; className?: string }) {
  switch (spineState(book)) {
    case "saved":
      return <Badge icon={<BookmarkIcon size={16} />} className={className}>{SAVED_ROW.title}</Badge>;
    case "finished":
      return <Badge tone="ink" icon={<CheckIcon size={16} />} className={className}>Finished</Badge>;
    case "drawing":
      // it waits for its turn: nothing is drawn now (the book page's badge)
      if (waitsInLine(book)) return <Badge shape="dashed" icon={<ClockIcon size={16} />} className={className}>{spineWord(book)}</Badge>;
      // no page count yet: the same words as the spine's tip
      return (
        <Badge tone="sky" icon={<PencilIcon size={16} />} className={className}>
          {gettingReady(book) ? "Getting ready to draw" : "Drawing now"}
        </Badge>
      );
    case "stopped":
      return <Badge tone="sun" icon={<PauseIcon size={16} />} className={className}>{stoppedWord(book)}</Badge>;
    case "unreadable":
      return <Badge tone="warn" icon={<CloseIcon size={16} />} className={className}>Couldn’t read PDF</Badge>;
    case "not-drawn":
      return <Badge shape="dashed" icon={<NotDrawnIcon size={16} />} className={className}>{spineWord(book)}</Badge>;
  }
}

/**
 * One square per planned page: drawn (ink), the page being drawn (sky with an ink edge), still to draw (an outline). The
 * square size follows the state, as in the frame: 12 px while drawing, 7 px when stopped.
 */
function ProgressGrid({ book }: { book: ShelfBook }) {
  const e = book.latest_edition;
  const total = e?.page_total ?? 0;
  if (!e || !(total > 0)) return null;
  const done = Math.min(total, Math.max(0, e.pages_accepted));
  const now = spineState(book) === "drawing" && !waitsInLine(book) && done < total ? 1 : 0;
  return (
    <div role="img" aria-label={`${done} of ${total} pages drawn`} className={cx(styles.grid, spineState(book) === "stopped" && styles.small)}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={cx(styles.cell, i < done ? styles.drawn : i < done + now ? styles.now : undefined)} />
      ))}
    </div>
  );
}

/** The volume's cover (B7, B9): its spine colour, the title and author, page 1 (or the blank, dashed or torn sheet), the mark and the count. */
function Cover({ book, svg, coverRef }: { book: ShelfBook; svg: string | null; coverRef: Ref<HTMLDivElement> }) {
  const state = spineState(book);
  const e = book.latest_edition;
  const count = state === "finished" || state === "saved" ? e?.pages_accepted : state === "drawing" || state === "stopped" ? e?.page_total : undefined;
  let picture: ReactNode;
  if (state === "unreadable") {
    picture = (
      <div className={styles.torn}>
        <span className={styles.huh}>?!</span>
        <span className={styles.file}>{book.title}</span>
      </div>
    );
  } else if (state === "not-drawn") {
    picture = <div className={styles.blankPage}>{spineWord(book)}</div>;
  } else {
    // page 1, or the blank sheet until page 1 is drawn
    picture = <div className={styles.page}>{svg ? <CoverSvg svg={svg} /> : null}</div>;
  }
  return (
    <div ref={coverRef} className={cx(styles.cover, styles[coverColour(book)])} data-fly="" aria-hidden="true">
      <div className={styles.coverHead}>
        <p className={styles.coverTitle}>{book.title}</p>
        {authorLine(book.author ?? "") ? (
          <p className={styles.coverAuthor}>
            <span className={styles.full}>{authorLine(book.author ?? "")}</span>
            <span className={styles.short}>{surname(book.author ?? "")}</span>
          </p>
        ) : null}
      </div>
      <div className={styles.coverPic}>{picture}</div>
      <div className={styles.coverFoot}>
        <SpineMark className={styles.coverMark} />
        {/* a book that is not yours says who made it */}
        <span className={styles.coverMaker}>{bookView(book) !== "maker" && book.owner_handle ? `@${book.owner_handle}` : ""}</span>
        <span className={styles.coverCount}>{typeof count === "number" && count > 0 ? count : ""}</span>
      </div>
    </div>
  );
}

export interface PickedVolumeProps {
  book: ShelfBook;
  /** The spine that was picked up: the cover flies out of it and back into it. */
  spineEl: HTMLElement;
  /** The volume is back on the shelf: unmount the dialog. */
  onClose: () => void;
  /** A resume went through after the volume was put back (no book page to open), or it did not go through: refresh the shelf. */
  onResumed?: () => void;
  /** Keep private was switched: refresh the shelf, so the spine shows its padlock. */
  onVisibility?: () => void;
  /** A saved volume is off the shelf: it leaves its row, and this dialog goes with it. */
  onUnsaved?: (bookId: string) => void;
}

/** The line under the title, with the maker of a saved volume set in bold. */
function Line({ text, handle }: { text: string; handle: string | null }) {
  const at = handle ? text.indexOf(`@${handle}`) : -1;
  if (at < 0) return text;
  const end = at + handle!.length + 1;
  return (
    <>
      {text.slice(0, at)}
      <b>{text.slice(at, end)}</b>
      {text.slice(end)}
    </>
  );
}

/**
 * A volume picked up off the shelf (design notes B7 desktop, B9 phone, B10 behaviour). One modal dialog, two layouts in CSS:
 * from 821 px the page stays still, the shelf dims behind a scrim and a speed-line burst, and the cover flies out of its slot
 * to the middle of the screen beside the actions; at 820 px and below the same parts sit in a bottom sheet. Esc, a click on
 * the scrim and Put back fly it back into its slot and return focus to the spine. Tab stays inside; the page behind is inert.
 */
export function PickedVolume({ book, spineEl, onClose, onResumed, onVisibility, onUnsaved }: PickedVolumeProps) {
  const router = useRouter();
  const me = useMe();
  const relay = useRelay();
  const freeLimit = me.free?.limit ?? null;
  const titleId = useId();
  const authorId = useId();
  const lineId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const state = spineState(book);
  const edition = book.latest_edition;
  // the spine's page 1 again: loadPage keeps an accepted page per tab, so this reads the spine's copy, not the network
  const { ref: coverRef, svg } = useFirstPage<HTMLDivElement>(edition?.id, pageOneWanted(book), pageOneKey(book));
  const [reduced] = useState(prefersReducedMotion);
  const t = pickupTimings(reduced);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const flightRef = useRef<Animation | null>(null);
  /** Set when the volume is put back: where focus goes once the dialog is gone (undefined: not put back, e.g. a link was followed). */
  const returnRef = useRef<HTMLElement | null | undefined>(undefined);
  const mountedRef = useRef(false);
  /** When the dialog opened (performance.now()): Resume drawing waits until the cover has landed and settled. */
  const openedAtRef = useRef<number | null>(null);
  /** Since when Resume drawing has been offered (null: not offered): a button that just appeared waits too. */
  const resumeSinceRef = useRef<number | null>(null);
  /** The edition Resume drawing would resume (null: not offered); when it changes, the clock restarts. */
  const resumeTargetRef = useRef<string | null>(resumeTarget(book, relay.key));
  /** Where and when the current press on Resume drawing began (its own pointerdown or fresh Enter / Space); one click uses it. */
  const resumeStartRef = useRef<{ el: EventTarget; at: number } | null>(null);
  /**
   * When "Press again to resume drawing." appeared on this button (a press was refused: too soon, or it did not begin on the
   * button); the next press 400 ms later is taken. Cleared when the button remounts, the edition changes or it is put back.
   */
  const lineRef = useRef<{ el: EventTarget; at: number } | null>(null);
  const [refused, setRefused] = useState(false);
  /** A volume whose drawing may stop, or that stopped: it has the room of that line from the start and as long as it is out. On a phone the sheet stands
   *  on its lower edge, so room that comes or goes under the buttons would move them away from the finger. */
  const [holdsRoom] = useState(() => resumeTarget(book) !== null || (state === "drawing" && bookView(book) !== "visitor"));
  /**
   * The cover has landed: until then nothing on the stage takes a click and a click on the scrim is ignored (the second click
   * of a double click on a spine lands there).
   */
  const [landed, setLanded] = useState(false);
  const landedRef = useRef(false);
  /** A resume, or a removal, is on its way (a ref too, so a second press in the same tick finds it). */
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // This browser's saved place in the finished volume. Read only after mount (the first render has no place, so the server
  // markup and the first client render are the same), before paint; storage that throws gives no place.
  const editionId = edition?.id ?? null;
  const [savedPage, setSavedPage] = useState<number | null>(null);
  useClientLayoutEffect(() => {
    setSavedPage(editionId ? readPosition(editionId) : null);
  }, [editionId]);

  // the line of a stopped volume can name a time of day ("They come back today at 5:30 am")
  const line = volumeLine(book, useNow(30_000, state === "stopped"));
  const actions = actionsFor(book, savedPage, relay.key);
  // Keep private is for the book's owner, in every state of the volume
  const keepPrivate = bookView(book) !== "visitor";
  const author = authorLine(book.author ?? "");

  // Whether a secret link is on, for the words beside Keep private: no list says it, so the volume asks for its own book. undefined: not known (yet).
  const [hasLink, setHasLink] = useState<boolean>();
  const linkAsk = useRef(0);
  const askLink = useCallback(async () => {
    const mine = ++linkAsk.current;
    setHasLink(undefined);
    const now = await getBook(book.id).catch(() => null);
    if (mine === linkAsk.current) setHasLink(now?.hasLink);
  }, [book.id]);
  const mayHaveLink = FEATURES.share && book.mine && !book.hidden;
  useEffect(() => {
    if (mayHaveLink) void askLink();
  }, [mayHaveLink, askLink]);
  const onShare = () => {
    if (mayHaveLink) void askLink();
    onVisibility?.();
  };
  // What Keep private says before the shelf's list does: Share beside it must not wait for that
  const [turning, setTurning] = useState<ShelfBook["turning"]>();
  const [kept, setKept] = useState<ShelfBook["visibility"] | null>(null); // null: what the list says
  useEffect(() => setKept((k) => (k === book.visibility ? null : k)), [book.visibility]);
  const shared = { ...book, visibility: kept ?? book.visibility, turning };
  const sharable = canShare(shared);
  /** It had Share when it was picked up: the place is held, so that nothing moves when the site owner makes a member's manga private. */
  const [hadShare] = useState(sharable);
  const onKept = (visibility: "public" | "private") => {
    setKept(visibility === book.visibility ? null : visibility);
    if (visibility === "private") {
      linkAsk.current++; // the switch ended it: an answer from before knows nothing of that
      setHasLink(false);
    }
    onVisibility?.();
  };

  // what a press said is about the volume that rests: once the shelf shows it drawing, "could not confirm" is over (also when the shelf knew first)
  useClientLayoutEffect(() => {
    if (state !== "stopped" && state !== "saved") setError(null);
  }, [state, error]);

  const putBack = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    // a press begun, or a "press again" granted, does not outlive the dialog
    resumeStartRef.current = null;
    lineRef.current = null;
    // focus leaves the actions at once (an Enter right after Esc presses nothing); the stage takes no click while it flies
    dialogRef.current?.focus({ preventScroll: true });
    const spine = spineOf(book.id, spineEl);
    const cover = coverRef.current;
    const done = () => {
      returnRef.current = spine;
      onClose();
    };
    const out = flightRef.current;
    // put back while it is still flying out: the same flight runs backwards from where it is (no jump)
    if (!reduced && spine && out && out.playState === "running") {
      setClosing(true);
      out.effect?.updateTiming({ fill: "both" });
      out.onfinish = done;
      // set at once (reverse() waits a frame or two, and the flight could land first)
      out.playbackRate = -1;
      return;
    }
    out?.cancel();
    // reduced motion: put back at once; the book left the shelf: no slot to fly to
    if (reduced || !spine || !cover || typeof cover.animate !== "function") {
      done();
      return;
    }
    setClosing(true);
    const { from, mid } = flightPath(rectOf(cover), rectOf(slotOf(spine)));
    const back = cover.animate([{ transform: "none" }, { transform: mid, offset: 0.5 }, { transform: from }], { duration: t.back, easing: EASE_BACK, fill: "forwards" });
    flightRef.current = back;
    back.onfinish = done;
  }, [book.id, spineEl, coverRef, onClose, reduced, t.back]);
  const putBackRef = useRef(putBack);
  putBackRef.current = putBack;

  // The flight out: from the spine's slot, turning to face you (B10). Measured before the first paint.
  useClientLayoutEffect(() => {
    const cover = coverRef.current;
    const spine = spineOf(book.id, spineEl);
    if (!reduced && cover && spine && typeof cover.animate === "function") {
      const { from, mid } = flightPath(rectOf(cover), rectOf(slotOf(spine)));
      flightRef.current = cover.animate([{ transform: from }, { transform: mid, offset: 0.5 }, { transform: "none" }], { duration: t.out, easing: EASE_OUT });
    }
    return () => {
      flightRef.current?.cancel();
      flightRef.current = null;
    };
    // once, when the volume is picked up
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While it is out: the page does not scroll, the app behind is inert (not reachable by Tab or a screen reader), Esc puts it
  // back, and focus moves into the dialog, then to the first action when the cover lands. The clean-up undoes all of it, so a
  // route change never leaves the page locked.
  useEffect(() => {
    mountedRef.current = true;
    const now = performance.now();
    openedAtRef.current = now;
    resumeSinceRef.current = resumeTargetRef.current !== null ? now : null;
    const land = window.setTimeout(() => {
      landedRef.current = true;
      setLanded(true);
    }, Math.max(t.out, t.fade));
    const unlock = lockScroll();
    const shell = spineEl.closest<HTMLElement>(".app-root") ?? document.querySelector<HTMLElement>(".app-root");
    const wasInert = !!shell?.hasAttribute("inert");
    if (shell && !wasInert) shell.setAttribute("inert", "");
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || anotherModalOpen(document)) return; // over the volume the share menu closes first
      e.preventDefault();
      putBackRef.current();
    };
    document.addEventListener("keydown", onKey);
    dialogRef.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => {
      const dialog = dialogRef.current;
      if (!dialog || closingRef.current) return;
      const active = document.activeElement;
      // the person already moved into the dialog: leave them there
      if (active && active !== dialog && dialog.contains(active)) return;
      focusFirstAction(dialog);
    }, focusDelay(t));
    return () => {
      mountedRef.current = false;
      window.clearTimeout(land);
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      unlock();
      if (shell && !wasInert) shell.removeAttribute("inert");
      if (returnRef.current !== undefined) focusShelf(returnRef.current);
    };
    // once, while the volume is out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A poll changed what the volume offers (a drawing book finished, or stopped). The actions are keyed by place and kind, so
  // a link stays the same element and keeps focus; one that became a button is a new element, and the old one took focus
  // with it: put focus back on the first action, so it never falls to <body>. Never onto Resume drawing (it spends money):
  // when that is now first, focus goes to the dialog itself, and a screen reader reads the title and the new line again. Run
  // before the paint, so no press lands between the change and the move. The resume clock starts (or restarts, when the
  // edition behind Resume drawing changes, or who pays for it) here too, and a press begun before the change no longer counts.
  const target = resumeTarget(book, relay.key);
  const actionsSig = actions.map((a) => `${a.label}:${a.href ?? (a.action ? `${a.action}@${target ?? ""}` : "")}`).join("|");
  const actionsSigRef = useRef(actionsSig);
  useClientLayoutEffect(() => {
    if (actionsSigRef.current === actionsSig) return;
    actionsSigRef.current = actionsSig;
    resumeSinceRef.current = nextResumeSince(resumeSinceRef.current, resumeTargetRef.current, target, performance.now());
    if (resumeTargetRef.current !== target) {
      resumeTargetRef.current = target;
      resumeStartRef.current = null;
      lineRef.current = null;
      setRefused(false);
    }
    const dialog = dialogRef.current;
    if (!dialog || closingRef.current) return;
    const active = document.activeElement;
    const inside = !!active && active !== dialog && dialog.contains(active);
    if (actions[0]?.action === "resume") {
      if (!inside || active === dialog.querySelector("[data-actions] button")) dialog.focus({ preventScroll: true });
      return;
    }
    if (inside) return;
    focusFirstAction(dialog);
    // only when the actions change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionsSig]);

  /** React hands on what happens in the share menu too, though it stands beside this dialog in the page. */
  const isHere = (e: KeyboardEvent<HTMLDivElement>) => e.currentTarget.contains(e.target as Node);

  /**
   * A held Enter or Space repeats: swallow the repeats, so the key that picked the volume up never presses an action. While
   * the volume flies back, no Enter or Space presses anything.
   */
  function onKeyDownCapture(e: KeyboardEvent<HTMLDivElement>) {
    if (!isHere(e)) return;
    if (isHeldActivation(e) || (closingRef.current && (e.key === "Enter" || e.key === " "))) e.preventDefault();
  }

  /** Tab and Shift+Tab stay inside the dialog (and stay put while it flies back). */
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Tab" || !isHere(e)) return;
    if (closingRef.current) {
      e.preventDefault();
      return;
    }
    const list = focusables(e.currentTarget);
    if (list.length === 0) {
      e.preventDefault();
      return;
    }
    const at = list.indexOf(document.activeElement as HTMLElement);
    const last = list.length - 1;
    if (e.shiftKey ? at <= 0 : at < 0 || at === last) {
      e.preventDefault();
      list[e.shiftKey ? last : 0].focus();
    }
  }

  /** A press on Resume drawing begins on the button itself: its own primary pointerdown, or its own fresh Enter or Space. */
  function startResumePointer(e: PointerEvent<HTMLButtonElement>) {
    if (e.isPrimary && e.button === 0) resumeStartRef.current = { el: e.currentTarget, at: performance.now() };
  }
  function startResumeKey(e: KeyboardEvent<HTMLButtonElement>) {
    if ((e.key === "Enter" || e.key === " ") && !e.repeat) resumeStartRef.current = { el: e.currentTarget, at: performance.now() };
  }
  /**
   * A press that will not end in a click on the button drops its mark: the pointer was cancelled (a scroll took it), or it
   * left the button while still held (dragged off). A touch leaves the button right after it lifts, before its click: that
   * leave has no button held, and keeps the mark. Any mark left over expires after RESUME_MARK_MS (resumePress).
   */
  function dropResumePointer(e: PointerEvent<HTMLButtonElement>) {
    if (e.type === "pointercancel" || e.buttons !== 0) resumeStartRef.current = null;
  }

  async function resume(e: MouseEvent<HTMLButtonElement>) {
    // one click uses the press that began it
    const start = resumeStartRef.current;
    resumeStartRef.current = null;
    // it starts a paid run: not twice (the ref, not the state: two presses in one tick), not while it flies back
    if (closingRef.current || busyRef.current) return;
    // and only a press that began on this button after it appeared, once it has been on screen for a moment (a held key, a
    // double click, a tap meant for the link it replaced, a synthetic click). A refused press says "Press again"; the next
    // press 400 ms after that is taken, bare or not (some screen readers press a button with a bare click).
    const startedAt = start && start.el === e.currentTarget ? start.at : null;
    const line = lineRef.current && lineRef.current.el === e.currentTarget ? lineRef.current.at : null;
    const clock = { openedAt: openedAtRef.current, resumeSince: resumeSinceRef.current };
    const verdict = resumePress(performance.now(), clock, startedAt, line, t);
    lineRef.current = verdict.lineAt === null ? null : { el: e.currentTarget, at: verdict.lineAt };
    setRefused(!verdict.accept);
    if (!verdict.accept) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    // Put back still works while it is on its way (the request can take until its time limit, and blocking it would trap the person that long);
    // if the volume is back on the shelf when the resume goes through, the shelf is refreshed instead of opening the book.
    const who = goesOn(book, relay.key)?.who;
    const failed = await resumeAndOpen(book, {
      resume: (id) => sendWith(relay, who, () => resumeEdition(id, who)),
      lane: who?.lane,
      go: (href) => {
        if (mountedRef.current) router.push(href);
        else onResumed?.();
      },
      limit: freeLimit,
    });
    if (!failed) return;
    // whether it may go on is the server's to say: after a refusal the shelf asks again, and Resume drawing goes when it would be refused
    onResumed?.();
    busyRef.current = false;
    if (mountedRef.current) {
      setBusy(false);
      setError(failed);
    }
  }

  /** Off the shelf. The feed still has it, so nothing is asked first. */
  function unsave() {
    if (closingRef.current || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    void sendSave(book.id, false, (saved, end) => {
      busyRef.current = false;
      if (!saved) onUnsaved?.(book.id);
      else if (mountedRef.current) {
        setBusy(false);
        // the session has ended: the app asks who is here, and the shelf becomes the one of a guest
        if (end === "signedOut") void me.refresh();
        else setError(SAVE.told[end]);
      }
    });
  }

  const actionButton = (a: VolumeAction, i: number) => {
    const Icon = ACTION_ICON[a.label] ?? (a.label.startsWith("Continue from page") ? BookIcon : ArrowRightIcon);
    const variant = a.kind;
    if (a.action === "unsave") {
      return (
        <Button key={actionKey(a, i)} variant={variant} className={cx(styles.act, styles.plain)} iconStart={<Icon size={20} />} loading={busy} onClick={unsave}>
          {busy ? SAVED_ROW.removing : a.label}
        </Button>
      );
    }
    if (a.action === "resume") {
      return (
        <Button
          key={actionKey(a, i)}
          variant={variant}
          className={styles.act}
          iconStart={<Icon size={20} />}
          loading={busy}
          accessibleName={busy ? `${a.label}: resuming` : undefined}
          onPointerDown={startResumePointer}
          onPointerCancel={dropResumePointer}
          onPointerLeave={dropResumePointer}
          onKeyDown={startResumeKey}
          onClick={resume}
        >
          {busy ? "Resuming" : a.label}
        </Button>
      );
    }
    return (
      <Button key={actionKey(a, i)} variant={variant} href={a.href} className={styles.act} iconStart={<Icon size={20} />}>
        {a.label}
      </Button>
    );
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={[author ? authorId : "", line ? lineId : ""].filter(Boolean).join(" ") || undefined}
      tabIndex={-1}
      className={cx(styles.dialog, closing && styles.out, !landed && styles.inactive)}
      data-landed={landed || undefined}
      onKeyDownCapture={onKeyDownCapture}
      onKeyDown={onKeyDown}
    >
      <div aria-hidden="true" className={styles.scrim} onClick={() => landedRef.current && putBack()} />
      <div aria-hidden="true" className={styles.burstWrap}>
        <Burst size={900} />
      </div>
      <div className={styles.stage}>
        <span aria-hidden="true" className={styles.handle} />
        <Cover book={book} svg={svg} coverRef={coverRef} />
        <div className={styles.panel}>
          {/* the page reads in the order the screen shows: on a desktop the badge is above the title (B7), on a phone it
              sits beside the cover under the title (B9). One of the two is display:none; a badge is not focusable. */}
          <StateBadge book={book} className={cx(styles.badge, styles.badgeTop)} />
          <h2 id={titleId} className={styles.title}>
            {book.title}
          </h2>
          {/* the phone sheet hides the author visually (B9); it stays here for a screen reader, and in the description */}
          {author ? (
            <p id={authorId} className={styles.author}>
              {author}
            </p>
          ) : null}
          <StateBadge book={book} className={cx(styles.badge, styles.badgeSide)} />
          <div className={styles.body}>
            {line ? (
              <p id={lineId} className={styles.line}>
                {state === "saved" ? <Line text={line} handle={book.owner_handle} /> : line}
              </p>
            ) : null}
            {state === "drawing" || state === "stopped" ? <ProgressGrid book={book} /> : null}
            {error ? <Notice tone="needs" role="alert" title={error} className={styles.notice} /> : null}
            <div className={styles.actions} data-actions="">
              {actions.map((a, i) => (a.action === "unsave" ? null : actionButton(a, i)))}
              {/* never the first: that is where Resume drawing is, or was */}
              {sharable || hadShare ? <ShareButton key="share" book={shared} part={(edition?.page_one_ready ? editionId : book.feed_edition_id) ?? null} onChange={onShare} className={cx(styles.share, !sharable && styles.unseen)} /> : null}
              {actions.map((a, i) => (a.action === "unsave" ? actionButton(a, i) : null))}
            </div>
            {!keepPrivate ? null : book.hidden ? (
              <HiddenNote book={book} line className={styles.keepPrivate} />
            ) : (
              <KeepPrivate book={{ ...book, hasLink: mayHaveLink && hasLink }} onChanged={onKept} onTurning={setTurning} onGone={onVisibility} className={styles.keepPrivate} />
            )}
            {/* The status line: always here (a live region must be in place before it speaks). While Resume drawing is offered, or
                may come (holdsRoom), its room is kept (the line's words, hidden), so nothing moves when it shows and a second press
                lands where the first did; otherwise it takes no room. */}
            <div className={styles.statusBox} data-status-box="" data-room={holdsRoom || target !== null ? againLine(actions) : undefined}>
              <p role="status" className={styles.status} data-status="">
                {refused ? againLine(actions) : ""}
              </p>
            </div>
          </div>
          <div className={styles.back}>
            <Button size="sm" className={styles.putBack} iconStart={<ArrowDownIcon size={20} />} onClick={putBack}>
              Put back
            </Button>
            <span className={styles.escHint}>
              <kbd className={shelf.kbd}>Esc</kbd>
              also puts it back
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The pick-up for a shelf (both its rows as one list): which volume is out (one at a time), the pick handler for the stand, and the dialog, rendered
 * through a portal into <body> (the app shell is made inert while it is open). The dialog follows the live book from the
 * poll. When a poll takes the book off the shelf (or the shelf empties), the volume is put away: the pick is cleared, so it
 * never reopens uninvited when books come back, and focus goes to the stand's tab stop (or the empty shelf's first control).
 * `said`: for a live region on the page, once the page is there again for a screen reader.
 */
export function usePickUp(books: readonly ShelfBook[] | null, { onResumed, onVisibility, onUnsaved }: Pick<PickedVolumeProps, "onResumed" | "onVisibility" | "onUnsaved"> = {}) {
  const [picked, setPicked] = useState<{ book: ShelfBook; spineEl: HTMLElement } | null>(null);
  const [removed, setRemoved] = useState(false);
  const pick = useCallback((book: ShelfBook, spineEl: HTMLElement) => {
    setRemoved(false);
    setPicked((p) => p ?? { book, spineEl });
  }, []);
  const unsaved = (bookId: string) => {
    setRemoved(true);
    onUnsaved?.(bookId);
  };
  const close = useCallback(() => setPicked(null), []);
  const live = picked ? (books?.find((b) => b.id === picked.book.id) ?? null) : null;
  const gone = !!picked && !live;
  const refocusRef = useRef(false);
  useEffect(() => {
    if (!gone) return;
    refocusRef.current = true;
    setPicked(null);
  }, [gone]);
  useEffect(() => {
    // after the commit that put the volume away (the dialog's clean-up has made the shell live again)
    if (picked || !refocusRef.current) return;
    refocusRef.current = false;
    focusShelf(null);
  }, [picked]);
  const dialog =
    picked && live
      ? createPortal(<PickedVolume key={picked.book.id} book={live} spineEl={picked.spineEl} onClose={close} onResumed={onResumed} onVisibility={onVisibility} onUnsaved={unsaved} />, document.body)
      : null;
  return { pickedId: live ? live.id : null, pick, dialog, said: removed && !picked ? SAVE.told.removed : "" };
}
