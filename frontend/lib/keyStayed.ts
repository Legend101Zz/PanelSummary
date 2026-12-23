/**
 * Signing out and deleting the account take the person's own model key out of this browser first. When that fails they go on all the same, and
 * the page that comes after says it once (KeyStayedNotice). What is kept for that is a mark in this tab: nothing of the key or the person.
 */
import { forgetKeys } from "@/lib/forgetKey";
import { mayUseOwnKey, type MeData } from "@/lib/me";
import { keyState } from "@/lib/ownKey/keyStore";
import { PAIRS, type PairId } from "@/lib/ownKey/pairs";

const MARK = "ps-key-stayed";

export function markKeyStayed(): void {
  try {
    window.sessionStorage.setItem(MARK, "1");
  } catch {} // storage is blocked: then it can't be said
}

/** Whether the mark is there, and takes it away. */
export function takeKeyStayed(): boolean {
  try {
    const there = window.sessionStorage.getItem(MARK) === "1";
    if (there) window.sessionStorage.removeItem(MARK);
    return there;
  } catch {
    return false;
  }
}

/** Whether a key of this person may still be here. A browser that does not say: only when this person could have saved one, else everybody in a private window would hear of a key they never had. */
async function mayBeHere(me: Pick<MeData, "status" | "user" | "ownKey">): Promise<boolean> {
  try {
    const looks = (Object.keys(PAIRS) as PairId[]).map((pair) => keyState(me.user?.id ?? "", pair));
    return (await Promise.all(looks)).some((s) => s.saved);
  } catch {
    return mayUseOwnKey(me);
  }
}

/** Removes the key, then lets the person go (`leave` asks our server; what it throws is thrown). What goes wrong with the key holds nobody up. The caller loads the page anew right after it. */
export async function leaveWithoutKey(me: Pick<MeData, "status" | "user" | "ownKey">, leave: () => Promise<unknown>): Promise<void> {
  const gone = await forgetKeys().then(
    () => true,
    () => false,
  );
  const stays = gone ? null : mayBeHere(me);
  await leave();
  if (!(await stays)) return;
  markKeyStayed();
  // the notice is at the top of the page that comes after, and Settings would go to the chapter that the address names
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
}
