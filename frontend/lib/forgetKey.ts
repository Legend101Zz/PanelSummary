/**
 * Takes the person's own model key out of this browser. First this page stops using it and the other open tabs are told, then it is removed. The
 * key itself never comes through here, and the message to the other tabs has nothing in it.
 *
 * Nobody waits for the other tabs. A tab that sleeps or is busy hears the message late, perhaps long after the key is gone, or never. Until then:
 *   - a request to the provider that is already out keeps its key, and goes on;
 *   - a new one finds no key: whoever makes a request must read the key from the store for it, and never keep it from one to the next;
 *   - what such a tab saves is not covered. It must ask who is signed in first (stillHere), and look at the store again when the message comes.
 */
import { removeKeys } from "@/lib/ownKey/keyStore";

const CHANNEL = "ps-key-goes";
const here = new Set<() => void>();
let tabs: BroadcastChannel | null = null;

/** Null in a browser that has no such channel: its other tabs find the key gone when they next ask for it. */
const open = (): BroadcastChannel | null => {
  try {
    return new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
};

const stopHere = () => {
  for (const stop of here) {
    try {
      stop();
    } catch {} // the others stop all the same, and the key goes
  }
};

/** `stop` ends what a page does with the key. It is called just before this tab removes the key; for a removal in another tab, when this tab gets round to it (see above). The result ends the listening. */
export function onKeyGoing(stop: () => void): () => void {
  if (!tabs && (tabs = open())) tabs.onmessage = stopHere;
  here.add(stop);
  return () => {
    here.delete(stop);
    if (here.size > 0) return;
    tabs?.close();
    tabs = null;
  };
}

/** Removes the key. It throws when it is not sure that the key is gone (removeKeys), after 5 seconds at the latest. */
export async function forgetKeys(): Promise<void> {
  stopHere();
  const others = tabs ?? open(); // a channel does not hear its own message
  others?.postMessage(null);
  if (others !== tabs) others?.close();
  await removeKeys();
}
