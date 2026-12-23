import { forgetKeys } from "@/lib/forgetKey";
import { stillHere } from "@/lib/me";
import { keyState } from "@/lib/ownKey/keyStore";
import type { PairId } from "@/lib/ownKey/pairs";
import { ownKeyWords } from "@/lib/words";
import { useTakesFocus } from "@/components/book/FreePages";
import { BinIcon, Button, CheckIcon, Notice } from "@/components/ui";
import styles from "./OwnKeyForm.module.css";

export type Removal = "running" | "gone" | "failed" | null;

/** Takes the key out of this browser. `gone` null: the browser does not say. `here` false: somebody else is signed in now, or nobody, and what this page says of a key is not about them. */
export async function takeKeyOut(person: string, pair: PairId): Promise<{ gone: boolean | null; here: boolean }> {
  const gone = await forgetKeys().then(
    () => true,
    () => keyState(person, pair).then((s) => !s.saved, () => null), // it may be done, and only told too late
  );
  return { gone, here: (await stillHere(person)) !== "no" };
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
