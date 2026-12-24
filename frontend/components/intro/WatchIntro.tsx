"use client";

import { useState, type ComponentType, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { anotherModalOpen } from "@/components/account/deleteAccount";
import { makeSlot } from "@/components/shell/nav";
import { Button } from "@/components/ui";
import { keepIntroSeen } from "@/lib/intro";
import { useMe } from "@/lib/me";
import { INTRO } from "@/lib/words";
import type { FilmProps } from "./Film";
import { loadIntro } from "./introFile";
import styles from "./WatchIntro.module.css";

/** In Settings: shows the first-visit film to whoever asks for it, as often as they like. */
export function WatchIntro() {
  const me = useMe();
  const [state, setState] = useState<"rest" | "loading" | "failed">("rest");
  const [shown, setShown] = useState<{ Film: ComponentType<FilmProps>; from: HTMLElement } | null>(null);
  const [example, setExample] = useState<string | null>(null);

  const press = async (e: MouseEvent<HTMLElement>) => {
    const from = e.currentTarget;
    setState("loading");
    try {
      const intro = await loadIntro();
      setState("rest");
      // the person has gone on while it was loaded: to another page, or into a dialog
      if (!from.isConnected || from.closest("[inert]") || anotherModalOpen(document)) return;
      keepIntroSeen(); // so that it does not come over the feed as well
      setShown({ Film: intro.Film, from });
      setExample(await intro.example);
    } catch {
      setState("failed");
    }
  };

  return (
    <div>
      <Button loading={state === "loading"} onClick={press}>
        {INTRO.again}
      </Button>
      {/* its place is always there, so that a failure does not push the page down; a new element each time, so that a screen reader hears it */}
      <p key={state} className={styles.problem} role={state === "failed" ? "alert" : undefined}>
        {state === "failed" ? INTRO.notLoaded : null}
      </p>
      {shown ? createPortal(<shown.Film onClose={() => setShown(null)} returnFocusTo={shown.from} add={makeSlot(me) === "shown" ? "/upload" : null} example={example} />, document.body) : null}
    </div>
  );
}
