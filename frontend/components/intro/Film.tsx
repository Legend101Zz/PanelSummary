"use client";

import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties } from "react";
import { focusThePage } from "@/components/account/Modal";
import { inertTheRest, keepTabInside, lockScroll } from "@/components/account/modalBehind";
import { Button } from "@/components/ui";
import { useReducedMotion } from "@/lib/hooks";
import { INTRO } from "@/lib/words";
import { PICTURES, SCENES, Scene, type Play } from "./scenes";
import { useFilmClock } from "./useFilmClock";
import styles, { FILM_STYLE } from "./filmStyle";

/** How long each scene is on. The last one stays. */
const DURATIONS = [3000, 4000, 6000, 4000];
/** What moves in the last scene has come to rest by then. */
const LAST_MS = 1200;
/** So long after the last scene came its buttons take no press: it was meant for the scene before. */
const NOT_YET_MS = 400;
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

export interface FilmProps {
  /** Skip, Close or Escape. Called once. */
  onClose: () => void;
  /** Where the focus goes when the film is over: the control that opened it. */
  returnFocusTo?: HTMLElement | null;
  /** The addresses of the two buttons on the last scene. null: that button is not there. A press on one changes the page, and does not call `onClose`. */
  add: string | null;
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
  const reduced = useReducedMotion();
  const { scene, next, paused } = useFilmClock({ durations: DURATIONS, moving: !reduced });
  const last = scene === DURATIONS.length;

  // the ways on are those of the moment when they come: one that is known later would move the others under a finger
  const came = useRef<Pick<FilmProps, "add" | "example"> | null>(null);
  if (last) came.current ??= { add, example };
  const ways = came.current ?? { add, example };

  const over = useRef(false);
  const end = () => {
    if (over.current) return;
    over.current = true;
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
  useEffect(() => {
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

  // Heard on the window, so that a press that is too early ends before the page behind hears it: the feed listens on the document, takes a press on a link for
  // leaving, and then writes its address no more.
  useLayoutEffect(() => {
    if (!last) return;
    /** Since when the finger has been quiet on this scene: since it came, or since a press that was too early. */
    let quiet = performance.now();
    const tooEarly = (e: MouseEvent) => {
      const at = e.target as Element;
      if (!root.current!.contains(at) || !at.closest("a") || e.timeStamp - quiet >= NOT_YET_MS) return;
      quiet = e.timeStamp;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("click", tooEarly, true);
    return () => window.removeEventListener("click", tooEarly, true);
  }, [last]);

  const playOf = (i: number): Play => (i < scene ? "done" : i === scene ? "now" : "none");
  return (
    <div
      ref={root}
      className={styles.film}
      role="dialog"
      aria-modal="true"
      aria-label={INTRO.label}
      aria-describedby={spoken}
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
        {last ? INTRO.over([ways.add && INTRO.add, ways.example && INTRO.example, INTRO.close].filter((way) => way !== null)) : null}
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
        <Button size="sm" className={styles.skip} onClick={end}>
          {last ? INTRO.close : INTRO.skip}
        </Button>
      </div>
      <div className={styles.board}>
        {SCENES.map((_, i) => (
          <Scene key={i} nth={i} play={playOf(i)}>
            {ways.add ? (
              <Button variant="primary" fullWidth href={ways.add} className={styles.action}>
                {INTRO.add}
              </Button>
            ) : null}
            {ways.example ? (
              <Button fullWidth href={ways.example} className={styles.action}>
                {INTRO.example}
              </Button>
            ) : null}
          </Scene>
        ))}
      </div>
    </div>
  );
}
