"use client";

import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties } from "react";
import { focusThePage } from "@/components/account/Modal";
import { inertTheRest, keepTabInside, lockScroll } from "@/components/account/modalBehind";
import { Button } from "@/components/ui";
import { useMedia } from "@/lib/hooks";
import { INTRO } from "@/lib/words";
import { holdPresses } from "./holdPresses";
import { PICTURES, SCENES, Scene, type Play } from "./scenes";
import { useFilmClock } from "./useFilmClock";
import styles, { FILM_STYLE } from "./filmStyle";

/** How long each scene is on. The last one stays. */
const DURATIONS = [3000, 4000, 6000, 4000];
/** What moves in the last scene has come to rest by then. */
const LAST_MS = 1200;
/** The faces of the film's words; the first one is on no other part of the feed. */
const LETTERING = ['900 1em "Zen Kaku Gothic New"', '700 1em "Zen Kaku Gothic New"', '400 1em "Dela Gothic One"'];
/** So long the film waits for them. (Safari's engine now and then says nothing at all when a face is lost.) */
const LETTERING_MS = 1500;

/**
 * When the film can begin: every picture is here and decoded. It fails when one of them does. It waits for the lettering too, so that no word changes its face
 * while it is read, but not for long: without it the words are there in another face, as everywhere on the site.
 */
export async function ready(): Promise<void> {
  let timer = 0;
  const enough = new Promise((resolve) => (timer = window.setTimeout(resolve, LETTERING_MS)));
  const lettering = Promise.race([Promise.allSettled(LETTERING.map((face) => document.fonts.load(face))), enough]).finally(() => window.clearTimeout(timer));
  await Promise.all(PICTURES.map((src) => Object.assign(new Image(), { src }).decode()));
  await lettering;
}

const STILL = "(prefers-reduced-motion: reduce)";

export interface FilmProps {
  /** Skip, Close or Escape. Called once. */
  onClose: () => void;
  /** Where the focus goes when the film is over: the control that opened it. */
  returnFocusTo?: HTMLElement | null;
  /** The addresses of the two buttons on the last scene. A press on one changes the page, and does not call `onClose`. */
  add: string;
  /** null: that button is not there. */
  example: string | null;
}

/**
 * The first-visit film (docs/superpowers/specs/2026-12-25-v04-intro-film-design.md): five scenes that say what the site does. It goes on by itself, a press
 * anywhere goes to the next scene, and the last one stays. It is a dialog over the page, and has to be a child of <body> (a portal), as Modal.
 * It keeps no note and asks no server: whoever shows it does that, after `ready()`.
 */
export function Film({ onClose, returnFocusTo = null, add, example }: FilmProps) {
  const root = useRef<HTMLDivElement>(null);
  const spoken = useId();
  // known in the first draw, which the server never makes: "Next" is there before anybody presses Tab
  const reduced = useMedia(STILL, window.matchMedia(STILL).matches);
  const { scene, next, paused } = useFilmClock({ durations: DURATIONS, moving: !reduced });
  const last = scene === DURATIONS.length;

  // the buttons are those of the moment when they come: one that is known later would move the others under a finger
  const came = useRef<{ example: string | null } | null>(null);
  if (last) came.current ??= { example };
  const other = came.current?.example;

  const over = useRef(false);
  const end = () => {
    if (over.current) return;
    over.current = true;
    holdPresses().changed(); // a second quick tap on Skip is not for what stands under it on the page
    onClose();
  };

  const opener = useRef(returnFocusTo);
  opener.current = returnFocusTo;
  useLayoutEffect(() => {
    const film = root.current!;
    const unlock = lockScroll();
    const live = inertTheRest(film);
    film.focus({ preventScroll: true });
    return () => {
      unlock();
      live();
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
      else if (film.contains(document.activeElement)) focusThePage();
    };
  }, []);

  const press = useRef({ next, end });
  press.current = { next, end };
  // before the first paint: whoever sees the film can press Escape
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (root.current!.hasAttribute("inert")) return; // another dialog lies over the film: the key is for that one
      if (e.key === "Escape") {
        e.preventDefault();
        press.current.end();
      } else if (e.key === "ArrowRight" || (e.key === " " && !(e.target as Element).closest("button"))) {
        // (on a button Space is a press of that button, which the browser makes of it)
        e.preventDefault();
        if (!e.repeat) press.current.next();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useLayoutEffect(() => {
    if (!last) return;
    const film = root.current!;
    // "Next" is gone, and the focus was on it. On the film itself one more Enter presses nothing, and Tab leads to the buttons.
    if (!film.contains(document.activeElement) && !film.hasAttribute("inert")) film.focus({ preventScroll: true });
    // the buttons of this scene come under a finger that was pressing for the scene before
    const hold = holdPresses({ on: (at) => film.contains(at) && !!at.closest("a") });
    hold.changed();
    return hold.stop;
  }, [last]);

  const playOf = (i: number): Play => (i < scene ? "done" : i === scene ? "now" : "none");
  return (
    <div
      ref={root}
      className={styles.film}
      role="dialog"
      aria-modal="true"
      aria-label={INTRO.label}
      aria-describedby={last ? undefined : spoken} // the focus can come back here then: the text was read already
      tabIndex={-1}
      // the keys of the page behind rest while a dialog with this mark is open (useKeys, anotherModalOpen)
      data-account-modal=""
      data-scene={scene + 1}
      data-paused={paused ? "" : undefined}
      style={{ "--time": `${last ? LAST_MS : DURATIONS[scene]}ms` } as CSSProperties}
      onClick={(e) => !(e.target as Element).closest("a, button") && next()}
      onKeyDown={keepTabInside}
    >
      {/* The style comes with the film, in the same draw, and goes with it. The site's policy lets it: 'unsafe-inline' in style-src (lib/csp.ts). A stricter one would leave the film bare. */}
      <style>{FILM_STYLE}</style>
      <ul id={spoken} className="sr-only">
        {[...INTRO.lines, ...INTRO.steps].map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      <p role="status" className="sr-only">
        {last ? INTRO.over([INTRO.add, ...(other ? [INTRO.example] : []), INTRO.close]) : reduced && scene > 0 ? INTRO.lines[scene] : null}
      </p>
      <div className={styles.top}>
        <div className={styles.marks} aria-hidden="true">
          {SCENES.map((_, i) => (
            <i key={i} data-play={playOf(i)}>
              <b />
            </i>
          ))}
        </div>
        <span className={styles.name} aria-hidden="true">
          PanelSummary
        </span>
        {reduced && !last ? (
          <Button size="sm" className={styles.forward} onClick={next}>
            {INTRO.next}
          </Button>
        ) : null}
        <Button size="sm" className={styles.skip} onClick={end}>
          {last ? INTRO.close : INTRO.skip}
        </Button>
      </div>
      <div className={styles.board}>
        {SCENES.map((_, i) => (
          <Scene key={i} nth={i} play={playOf(i)}>
            <Button variant="primary" fullWidth href={add} className={styles.action}>
              {INTRO.add}
            </Button>
            {other ? (
              <Button fullWidth href={other} className={styles.action}>
                {INTRO.example}
              </Button>
            ) : null}
          </Scene>
        ))}
      </div>
    </div>
  );
}
