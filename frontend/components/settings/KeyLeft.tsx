"use client";

import { useContext, useEffect, useState } from "react";
import { onKeyGoing } from "@/lib/forgetKey";
import { useMe } from "@/lib/me";
import { keyState } from "@/lib/ownKey/keyStore";
import { PAIRS, type PairId } from "@/lib/ownKey/pairs";
import { OWN_KEYS_OFF } from "@/lib/words";
import { LetGo, LOOK_AGAIN, RemoveKey, takeKeyOut, type Removal } from "./RemoveKey";
import styles from "./OwnKeyForm.module.css";

/**
 * The pair of which this person still has a key in this browser. `person`: the account, asked for only when it may not use a key of its own (now);
 * else null. The answer comes a moment after the page, and only for these people: nobody else waits for it.
 */
export function useKeyLeft(person: string | null): PairId | null {
  const [left, setLeft] = useState<{ person: string; pair: PairId } | null>(null);
  useEffect(() => {
    if (!person) return;
    const look = async () => {
      for (const pair of Object.keys(PAIRS) as PairId[]) if ((await keyState(person, pair)).saved) return setLeft({ person, pair });
    };
    look().catch(() => undefined); // the browser does not say: there is nothing to speak of
  }, [person]);
  return left && left.person === person ? left.pair : null;
}

/** A key that its person can't use now, because own keys are switched off or making is closed: it is still theirs to remove. */
export function KeyLeft({ person, pair }: { person: string; pair: PairId }) {
  const { refresh } = useMe();
  const letGo = useContext(LetGo);
  const [removal, setRemoval] = useState<Removal>(null);
  // Another tab can take it out too. Then this page says that it is gone; the chapter stays, so nothing under it moves.
  useEffect(() => {
    let later = 0;
    const end = onKeyGoing(() => {
      window.clearTimeout(later);
      later = window.setTimeout(() => void keyState(person, pair).then((s) => !s.saved && setRemoval("gone"), () => undefined), LOOK_AGAIN);
    });
    return () => {
      window.clearTimeout(later);
      end();
    };
  }, [person, pair]);
  async function remove() {
    if (removal === "running") return;
    setRemoval("running");
    const { gone, here } = await takeKeyOut(person, pair);
    setRemoval(gone ? "gone" : "failed");
    if (here) return;
    await refresh();
    letGo(false);
  }
  return (
    <div className={styles.lives}>
      {removal === "gone" ? null : <p>{OWN_KEYS_OFF}</p>}
      <RemoveKey provider={PAIRS[pair].provider} offer={removal !== "gone"} removal={removal} onRemove={() => void remove()} />
    </div>
  );
}
