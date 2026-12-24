"use client";

import { useSearchParams } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { inertTheRest } from "@/components/account/modalBehind";
import { makeSlot } from "@/components/shell/nav";
import { introSeen, keepIntroSeen, playsHere } from "@/lib/intro";
import { useMe } from "@/lib/me";
import { loadIntro, type Intro } from "./introFile";
import styles from "./cover.module.css";

/** Whether this page load has had its decision. It holds as long as the document: whoever comes back to the feed is not asked again. */
let decided = false;

/** The address that the document was loaded with. The one in the bar has lost its marks by now (SignInNotice, dropSave). */
const loadedWith = (): string => performance.getEntriesByType("navigation")[0]?.name ?? window.location.href;

/** When a tab that is in the background comes to the front. */
const lookedAt = () =>
  new Promise<void>((resolve) => {
    const look = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", look);
      resolve();
    };
    document.addEventListener("visibilitychange", look);
  });

/** The film's paper over the feed while the film loads. For the keys of the feed it is a dialog, and nothing behind it can be reached. */
function Cover() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => inertTheRest(root.current!), []);
  return createPortal(<div ref={root} className={styles.cover} data-account-modal="" />, document.body);
}

const USED = ["pointerdown", "wheel", "keydown"] as const;

/**
 * Decides once for each page load, when the server has said who this is, whether the first-visit film plays over the feed (playsHere), and shows it. It stands
 * beside the feed, which loads as if there were no film: when the film cannot begin in time the feed is there, no note is kept, and the next visit tries again.
 */
export function IntroGate() {
  const me = useMe();
  const search = useSearchParams().toString();
  /** With what in its address the feed was opened. Soon after, the feed writes the manga on the screen into it. */
  const [opened] = useState(search);
  const [now, setNow] = useState<"feed" | "cover" | Intro>("feed");
  const [example, setExample] = useState<string | null>(null);

  // Somebody turns out to be signed in: a sign-in in another tab. In this same draw it is gone, before the site's own dialog for them (HandleDialog) comes and
  // makes everything else on the page inert.
  if (me.user && now !== "feed") setNow("feed");

  const here = useRef(false);
  const used = useRef(false);
  useLayoutEffect(() => {
    here.current = true;
    const use = () => void (used.current = true);
    USED.forEach((type) => window.addEventListener(type, use, { capture: true, passive: true }));
    return () => {
      here.current = false;
      USED.forEach((type) => window.removeEventListener(type, use, { capture: true }));
    };
  }, []);

  // before the browser paints: the cover comes with the answer, not after it
  useLayoutEffect(() => {
    if (decided || me.status === "loading") return;
    decided = true;
    if (used.current || !playsHere({ pathname: "/feed", search: opened, loaded: loadedWith(), me, seen: introSeen() })) return;
    setNow("cover");
    const instead = (next: "feed" | Intro) => setNow((was) => (was === "cover" ? next : was));
    void (async () => {
      if (document.visibilityState !== "visible") {
        await lookedAt(); // the time that the film has to come runs only while somebody waits for it
        if (!here.current || introSeen()) return instead("feed"); // the person has left the feed, or another tab has shown it
      }
      try {
        const intro = await loadIntro();
        // the note comes first: a browser that does not keep it would show the film at every visit
        if (!here.current || introSeen() || !keepIntroSeen()) return instead("feed");
        instead(intro);
        setExample(await intro.example);
      } catch {
        instead("feed");
      }
    })();
  }, [me, opened]);

  if (now === "feed") return null;
  if (now === "cover") return <Cover />;
  return createPortal(<now.Film onClose={() => setNow("feed")} add={makeSlot(me) === "shown" ? "/upload" : null} example={example} />, document.body);
}
