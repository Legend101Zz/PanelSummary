"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { inertTheRest } from "@/components/account/modalBehind";
import { makeHref } from "@/components/shell/nav";
import { canKeepIntro, introSeen, keepIntroSeen, playsFor, playsHere } from "@/lib/intro";
import { useMe } from "@/lib/me";
import { INTRO } from "@/lib/words";
import { LIMIT_MS, loadIntro, type Intro } from "./introFile";
import styles from "./cover.module.css";

/** Whether this page load has had its decision. It holds as long as the document: whoever comes back to the feed gets no second one. */
let decided = false;

/** The address that the document was loaded with. The one in the bar has lost its marks by now (SignInNotice, dropSave), and counts when the browser says none of ours. */
function loadedWith(): string {
  const name = performance.getEntriesByType("navigation")[0]?.name;
  return name?.startsWith(`${window.location.origin}/`) ? name : window.location.href;
}

/** Whether somebody pressed something on the server's picture of the feed before this script ran. On a page that was loaded elsewhere it was the way here. */
const usedBefore = (loaded: string): boolean => new URL(loaded).pathname === "/feed" && navigator.userActivation?.hasBeenActive === true;

/** A wait that is shorter than this is not spoken of. */
const SAY_MS = 400;

/**
 * The film's paper over the feed until the film is here. For the keys of the feed it is a dialog, and nothing behind it can be reached: so it says to a screen
 * reader that something is loading, once somebody looks at the tab (`inView`).
 */
function Cover({ inView }: { inView: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [says, setSays] = useState(false);
  useLayoutEffect(() => inertTheRest(root.current!), []);
  useEffect(() => {
    if (!inView) return;
    const timer = window.setTimeout(() => setSays(true), SAY_MS);
    return () => window.clearTimeout(timer);
  }, [inView]);
  return createPortal(
    <div ref={root} className={styles.cover} data-account-modal="">
      <p role="status" className="sr-only">
        {says ? INTRO.loading : null}
      </p>
    </div>,
    document.body,
  );
}

/**
 * The first-visit film over the feed, once for each page load. Where it can play (playsHere) its paper lies over the feed from our first moment there, so that
 * nothing pops over a manga that somebody began to read. It says nothing about who this is. The server's answer does (playsFor): for a visitor the film comes,
 * for anybody else the paper goes. The feed loads behind it as if there were no film: when the film cannot begin in time the feed is there, no note is kept,
 * and the next visit tries again.
 */
export function IntroGate() {
  const me = useMe();
  const search = useSearchParams().toString();
  // the server draws nothing, and neither does the first draw here
  const [now, setNow] = useState<"feed" | "cover" | (Pick<Intro, "Film"> & { add: string })>("feed");
  const [inView, setInView] = useState(false);
  const [example, setExample] = useState<string | null>(null);

  // The paper goes when the film is not for this person, or the server does not answer. The film itself goes only when somebody turns out to be signed in while it
  // plays: a sign-in in another tab. In this same draw it is gone, before the site's own dialog for them (HandleDialog) comes and makes everything else inert.
  const make = makeHref(me);
  const theirs = playsFor(me, make);
  if (now !== "feed" && (now === "cover" ? theirs === false : me.user)) setNow("feed");

  // Before the browser paints, and with the address of the first draw: soon after, the feed writes the manga on the screen into it.
  useLayoutEffect(() => {
    if (decided) return;
    decided = true;
    const loaded = loadedWith();
    if (playsHere({ search, loaded, seen: introSeen(), used: usedBefore(loaded) }) && canKeepIntro()) setNow("cover");
  }, [search]);

  /** Whether the cover stands. It has one end: what comes after that, also before the next draw, is too late. */
  const up = useRef(false);
  const end = (next: typeof now) => {
    if (up.current) setNow(next);
    up.current = false;
  };

  const cover = now === "cover";
  useLayoutEffect(() => {
    if (!cover) return;
    up.current = true;
    let timer = 0;
    // A tab that nobody has looked at yet waits, and its time begins when somebody does. From then on it runs, also when they look away again: a film that is
    // here by then waits in its first scene (useFilmClock).
    const look = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", look);
      if (introSeen()) return end("feed"); // another tab has shown it meanwhile
      timer = window.setTimeout(() => end("feed"), LIMIT_MS);
      setInView(true);
    };
    document.addEventListener("visibilitychange", look);
    look();
    return () => {
      up.current = false;
      document.removeEventListener("visibilitychange", look);
      window.clearTimeout(timer);
    };
  }, [cover]);

  // only now: nothing of the film is loaded for somebody who is signed in
  const wanted = cover && inView && theirs === true;
  useEffect(() => {
    if (!wanted || !make) return;
    loadIntro().then(
      (intro) => {
        if (!up.current) return;
        // the note comes first: a browser that does not keep it would show the film at every visit
        if (introSeen() || !keepIntroSeen()) return end("feed");
        end({ Film: intro.Film, add: make });
        void intro.example.then(setExample);
      },
      () => end("feed"),
    );
  }, [wanted]);

  // A press or a key that begins on the cover is for nobody, also when the film or the feed stands there by the time it ends: on a touch screen the click goes to
  // what is under the finger when it leaves, and a key that is held goes on.
  useLayoutEffect(() => {
    let pressed = false;
    let held: string | null = null;
    const take = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const onDown = () => void (pressed = up.current);
    const onClick = (e: MouseEvent) => {
      if (pressed && e.detail > 0) take(e); // (0: made by a key or a screen reader)
      pressed = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (up.current) held = e.code;
      else if (!e.repeat) held = null;
      if (held !== e.code) return;
      if (e.key !== "Escape") return e.stopImmediatePropagation(); // the browser may have it: a reload, the way to its own bar
      take(e);
      end("feed");
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  if (now === "feed") return null;
  if (now === "cover") return <Cover inView={inView} />;
  return createPortal(<now.Film onClose={() => setNow("feed")} add={now.add} example={example} />, document.body);
}
