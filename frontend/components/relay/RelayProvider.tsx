"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { API_URL, type OwnKeyRun } from "@/lib/api";
import { onKeyGoing } from "@/lib/forgetKey";
import { useComeBack } from "@/lib/hooks";
import { mayUseOwnKey, stillHere, useMe } from "@/lib/me";
import { keyState, readKey } from "@/lib/ownKey/keyStore";
import type { PairId } from "@/lib/ownKey/pairs";
import { connectRelay } from "@/lib/ownKey/relayTab";
import { OFF, relayKeeper, type Keeper, type RelayLine } from "./keeper";
import { useLeaveQuestion, useScreenOn, useWakeUp } from "./whileDrawing";

/** The one pair there is (lib/ownKey/pairs.ts). */
export const PAIR: PairId = "minimax-flash";

/** The person's key in this browser, without the key. `saved` null: not looked yet. */
export interface KeyHere {
  saved: boolean | null;
  tested_at: string | null;
}
const NOT_KNOWN: KeyHere = { saved: null, tested_at: null };
/** Also in a browser that can't keep a key. */
const NO_KEY: KeyHere = { saved: false, tested_at: null };

/** Why a press on the person's own key can go out now, or can't. "gone": somebody else is signed in now, or nobody. "no-answer": our server did not say who. */
export type Ready = "open" | "no-key" | "no-line" | "no-answer" | "gone";
/** A press asks who is signed in, and just after it a socket opens: that one need not ask again. */
const SURE_FOR_MS = 5000;

export interface Relay extends RelayLine {
  key: KeyHere;
  /** Before a paid request on the person's own key: opens the socket and waits for it. */
  ready(): Promise<Ready>;
  /** After it: this tab draws that run. */
  start(run: OwnKeyRun): void;
}

export const RelayContext = createContext<Relay>({ ...OFF, key: NOT_KNOWN, ready: async () => "no-line", start: () => undefined });
export const useRelay = (): Relay => useContext(RelayContext);

/** The address of the socket. The API's own address can be a path of this site. */
export function relayUrl(api: string, page: string): string {
  const url = new URL(`${api}/relay`, page);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

/**
 * Keeps this tab's line to our server while a manga is drawn on the person's own key, on every screen of the site. It stands in the root layout, so a
 * change of screen does not end it. The person is the one of the page's first answer: when somebody else is here later, the line ends and the key of
 * the first is not used again.
 */
export function RelayProvider({ children }: { children?: ReactNode }) {
  const me = useMe();
  const path = usePathname();
  const [line, setLine] = useState<RelayLine>(OFF);
  const [key, setKey] = useState<KeyHere>(NOT_KNOWN);
  const person = useRef<{ id: string; here: boolean } | null>(null);
  const refresh = useRef(me.refresh);
  refresh.current = me.refresh;
  /** Counts what makes an older look into the key store worthless. */
  const looks = useRef(0);

  const made = useRef<Keeper | null>(null);
  /** When our server last said that the person is still here. */
  const sure = useRef(0);
  /** Another tab can have signed the person out, and somebody else in: then nothing of theirs goes on here, and the page asks who it is. */
  const isHere = useRef(async (): Promise<"yes" | "no" | "unknown"> => {
    const here = await stillHere(person.current!.id);
    sure.current = here === "yes" ? Date.now() : 0;
    if (here === "no") {
      made.current?.close();
      void refresh.current();
    }
    return here;
  }).current;
  made.current ??= relayKeeper({
    connect: (on) => {
      const { id } = person.current!;
      const dial = () => connectRelay({ url: relayUrl(API_URL, location.href), person: id, getKey: (pair) => readKey(id, pair), ...on });
      if (Date.now() - sure.current < SURE_FOR_MS) return dial();
      let closed = false;
      let socket: { close(): void } | null = null;
      // No answer: it opens all the same, and tries again by itself. The socket says whose it is, and our server refuses it for anybody else.
      void isHere().then((here) => {
        if (!closed && here !== "no") socket = dial();
      });
      return {
        close() {
          closed = true;
          socket?.close();
        },
      };
    },
    report: setLine,
    askAgain: () => void refresh.current(),
  });
  const keeper = made.current;

  const look = useCallback(async (): Promise<KeyHere> => {
    const mine = ++looks.current;
    if (!person.current?.here) return NOT_KNOWN;
    const found = await keyState(person.current.id, PAIR).catch(() => NO_KEY);
    if (mine !== looks.current) return NOT_KNOWN;
    setKey((was) => (was.saved === found.saved && was.tested_at === found.tested_at ? was : found));
    return found;
  }, []);

  useEffect(() => {
    if (me.status !== "ready") return; // no answer says nothing about who is here
    if (me.user) person.current ??= { id: me.user.id, here: true };
    if (!person.current) return;
    person.current.here = me.user?.id === person.current.id;
    if (!person.current.here) {
      looks.current++;
      keeper.close();
      setKey(NOT_KNOWN);
    } else if (!me.ownKeyRun) keeper.noRun();
    else if (key.saved) keeper.open(me.ownKeyRun);
  }, [me, key.saved, keeper]);

  const wanted = me.status === "ready" && !!me.user && (mayUseOwnKey(me) || !!me.ownKeyRun);
  useEffect(() => {
    if (wanted) void look();
  }, [wanted, path, look]); // the path: a key may have been added or tested in Settings
  useComeBack(look, wanted); // or in another tab

  useEffect(() => {
    const end = onKeyGoing(() => {
      looks.current++;
      keeper.close();
      setKey(NO_KEY);
    });
    return () => {
      end();
      keeper.close();
    };
  }, [keeper]);

  const draws = line.run !== null && line.state !== "off";
  useScreenOn(draws);
  useLeaveQuestion(draws, useCallback(() => keeper.line().run !== null, [keeper]));
  useWakeUp(draws, keeper.wake);

  const ready = useCallback(async (): Promise<Ready> => {
    if (!person.current?.here) return "gone";
    const here = await isHere();
    if (here !== "yes") return here === "no" ? "gone" : "no-answer";
    if (!(await look()).saved) return person.current.here ? "no-key" : "gone";
    return (await keeper.ready()) ? "open" : "no-line";
  }, [isHere, keeper, look]);

  const relay = useMemo<Relay>(() => ({ ...line, key, ready, start: keeper.start }), [line, key, ready, keeper]);
  return <RelayContext.Provider value={relay}>{children}</RelayContext.Provider>;
}
