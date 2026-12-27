import { createContext, useContext } from "react";
import type { OwnKeyRun } from "@/lib/api";
import type { PairId } from "@/lib/ownKey/pairs";

// What the screens know of the relay. Apart from RelayProvider, which only the root layout needs: whatever imports that one takes the whole of it into its script.

/** The one pair there is (lib/ownKey/pairs.ts). */
export const PAIR: PairId = "minimax-flash";

/** The person's key in this browser, without the key. `saved` null: not looked yet. */
export interface KeyHere {
  saved: boolean | null;
  tested_at: string | null;
}
export const NOT_KNOWN: KeyHere = { saved: null, tested_at: null };
/** Also in a browser that can't keep a key. */
export const NO_KEY: KeyHere = { saved: false, tested_at: null };

/** What the page shows of its line to our server. "lost": it was open or tried to be, and tries again by itself. */
export interface RelayLine {
  state: "off" | "connecting" | "open" | "lost";
  /** The requests that went from this tab to the provider for the run. */
  calls: number;
  run: OwnKeyRun | null;
}
export const OFF: RelayLine = { state: "off", calls: 0, run: null };

/** Why a press on the person's own key can go out now, or can't. "gone": nobody is signed in now. "other": somebody else is. "no-answer": our server did not say who. */
export type Ready = "open" | "no-key" | "no-line" | "no-answer" | "gone" | "other";

export interface Relay extends RelayLine {
  key: KeyHere;
  /** The manga that this browser drew when its key was taken out. Our server finds no tab for it and stops it, some seconds later. */
  stoppedHere: string | null;
  /** The page was loaded for another person than the one who is signed in now, who could use a key of their own: here they can't until the page is loaded again. */
  someoneElse: boolean;
  /** Before a paid request on the person's own key: opens the socket and waits for it. */
  ready(): Promise<Ready>;
  /** After it: this tab draws that run. */
  start(run: OwnKeyRun): void;
}

export const RelayContext = createContext<Relay>({ ...OFF, key: NOT_KNOWN, stoppedHere: null, someoneElse: false, ready: async () => "no-line", start: () => undefined });
export const useRelay = (): Relay => useContext(RelayContext);
