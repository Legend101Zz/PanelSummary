import { createContext } from "react";
import { forgetKeys } from "@/lib/forgetKey";
import { stillHere } from "@/lib/me";
import { keyState } from "@/lib/ownKey/keyStore";
import type { PairId } from "@/lib/ownKey/pairs";
import { ownKeyWords } from "@/lib/words";
import { useTakesFocus } from "@/components/book/FreePages";
import { BinIcon, Button, CheckIcon, Notice } from "@/components/ui";
import styles from "./OwnKeyForm.module.css";

/** Told by a panel that held a key of the person before when it finds another account here, or none, after the page has turned into theirs. `typed`: there was one in the field. The panel itself is gone by then, so the page says why (LetGoNotice). */
export const LetGo = createContext<(typed: boolean) => void>(() => undefined);

export type Removal = "running" | "gone" | "failed" | null;

/** How long after "the key goes" (onKeyGoing) a page looks whether it went: the message comes just before the removal starts, and a look after that waits for its end. */
export const LOOK_AGAIN = 1000;
/** How long a person whose key is gone already waits for our server before they read it. */
const WAIT_FOR_SERVER = 2000;

/**
 * Takes the key out of this browser. `gone` null: the browser does not say. `here` false: somebody else is signed in now, or nobody, and what this
 * page says of a key is not about them. A server that does not say it in time changes nothing: the words are about this browser.
 */
export async function takeKeyOut(person: string, pair: PairId): Promise<{ gone: boolean | null; here: boolean }> {
  const gone = await forgetKeys().then(
    () => true,
    () => keyState(person, pair).then((s) => !s.saved, () => null), // it may be done, and only told too late
  );
  let timer = 0;
  const late = new Promise<"unknown">((say) => (timer = window.setTimeout(() => say("unknown"), WAIT_FOR_SERVER)));
  const here = (await Promise.race([stillHere(person), late])) !== "no";
  window.clearTimeout(timer);
  return { gone, here };
}

/** "Remove key from this browser", and what came of it. `offer`: there is something to remove, or it is not known. */
export function RemoveKey({ provider, offer, removal, onRemove }: { provider: string; offer: boolean; removal: Removal; onRemove: () => void }) {
  const w = ownKeyWords(provider).lives;
  // the button goes when the key is gone: the line that says so takes the focus it had
  const line = useTakesFocus<HTMLParagraphElement>(removal === "gone");
  return (
    <>
      {removal === "gone" ? (
        <p ref={line} tabIndex={-1} role="status" className={styles.savedLine}>
          <CheckIcon size={20} strokeWidth={2.6} />
          {w.removed}
        </p>
      ) : null}
      {removal === "failed" ? (
        <Notice tone="needs" role="alert" className={styles.box}>
          <b>{w.notRemoved[0]}</b> {w.notRemoved[1]}
        </Notice>
      ) : null}
      {offer || removal === "running" ? (
        <Button variant="quiet" className={styles.remove} iconStart={<BinIcon size={20} />} disabled={removal === "running"} onClick={onRemove}>
          {w.remove}
        </Button>
      ) : null}
    </>
  );
}
