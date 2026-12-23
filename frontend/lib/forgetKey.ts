/**
 * Takes the person's own model key out of this browser: first every open page of the site stops using it, in this tab and in the others, then
 * it is removed. The key itself never comes through here, and the message to the other tabs has nothing in it.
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

/** `stop` ends what a page does with the key. It is called just before the key is removed, by this tab or by another. The result ends the listening. */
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
