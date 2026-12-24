"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { API_URL, type OwnKeyRun } from "@/lib/api";
import { onKeyGoing } from "@/lib/forgetKey";
import { useComeBack } from "@/lib/hooks";
import { mayUseOwnKey, useMe, whoIsHere } from "@/lib/me";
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

/** Why a press on the person's own key can go out now, or can't. "gone": nobody is signed in now. "other": somebody else is. "no-answer": our server did not say who. */
export type Ready = "open" | "no-key" | "no-line" | "no-answer" | "gone" | "other";
const REFUSED = { other: "other", nobody: "gone" } as const;
/** A press asks who is signed in, and just after it a socket opens: that one need not ask again. */
const SURE_FOR_MS = 5000;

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

/** The address of the socket. The API's own address can be a path of this site. */
export function relayUrl(api: string, page: string): string {
  const url = new URL(`${api}/relay`, page);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

/**
 * Keeps this tab's line to our server while a manga is drawn on the person's own key, on every screen of the site. It stands in the root layout, so a
 * change of screen does not end it. The person is the one of the page's first answer: when somebody else is here later, the line ends and the key of
 * the first is not used again. A key of the other one is not used here either: SomeoneElseNotice asks them to load the page again.
 */
export function RelayProvider({ children }: { children?: ReactNode }) {
  const me = useMe();
  const path = usePathname();
  const [line, setLine] = useState<RelayLine>(OFF);
  const [key, setKey] = useState<KeyHere>(NOT_KNOWN);
  const [stoppedHere, setStoppedHere] = useState<string | null>(null);
  const [someoneElse, setSomeoneElse] = useState(false);
  const person = useRef<{ id: string; now: "same" | "other" | "nobody" } | null>(null);
  const refresh = useRef(me.refresh);
  refresh.current = me.refresh;
  /** Counts what makes an older look into the key store worthless. */
  const looks = useRef(0);
  const newest = useRef<Promise<KeyHere> | null>(null);

  const made = useRef<Keeper | null>(null);
  /** When our server last said that the person is still here. */
  const sure = useRef(0);
  /** Another tab can have signed the person out, and somebody else in: then nothing of theirs goes on here, and the page asks who it is. */
  const ask = useRef(async (): ReturnType<typeof whoIsHere> => {
    const who = await whoIsHere(person.current!.id);
    sure.current = who === "same" ? Date.now() : 0;
    if (who === "other" || who === "nobody") {
      made.current?.close();
      void refresh.current();
    }
    return who;
  }).current;
  made.current ??= relayKeeper({
    connect: (on) => {
      const { id } = person.current!;
      const dial = () => connectRelay({ url: relayUrl(API_URL, location.href), person: id, getKey: (pair) => readKey(id, pair), ...on });
      if (Date.now() - sure.current < SURE_FOR_MS) return dial();
      let closed = false;
      let socket: { close(): void } | null = null;
      // No answer: it opens all the same, and tries again by itself. The socket says whose it is, and our server refuses it for anybody else.
      void ask().then((who) => {
        if (!closed && (who === "same" || who === "unknown")) socket = dial();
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

  const look = useCallback((): Promise<KeyHere> => {
    const mine = ++looks.current;
    const find = async (id: string): Promise<KeyHere> => {
      const found = await keyState(id, PAIR).catch(() => NO_KEY);
      // a newer look knows better, and whoever waits for this one hears what that one finds; there is none when the key went, or the person
      if (mine !== looks.current) return newest.current !== asked ? newest.current! : NOT_KNOWN;
      setKey((was) => (was.saved === found.saved && was.tested_at === found.tested_at ? was : found));
      if (found.saved) setStoppedHere(null);
      return found;
    };
    const asked = person.current?.now === "same" ? find(person.current.id) : Promise.resolve(NOT_KNOWN);
    newest.current = asked;
    return asked;
  }, []);

  useEffect(() => {
    if (me.status !== "ready") return; // no answer says nothing about who is here
    if (me.user) person.current ??= { id: me.user.id, now: "same" };
    if (!person.current) return;
    const before = person.current.now;
    person.current.now = !me.user ? "nobody" : me.user.id === person.current.id ? "same" : "other";
    setSomeoneElse(person.current.now === "other" && (mayUseOwnKey(me) || !!me.ownKeyRun));
    if (before === "other" && person.current.now === "same") void look(); // their key was not known here meanwhile
    if (person.current.now !== "same") {
      looks.current++;
      keeper.close();
      setKey(NOT_KNOWN);
    } else if (!me.ownKeyRun) keeper.noRun();
    else if (key.saved) keeper.open(me.ownKeyRun);
  }, [me, key.saved, keeper, look]);

  const wanted = me.status === "ready" && !!me.user && (mayUseOwnKey(me) || !!me.ownKeyRun);
  useEffect(() => {
    if (wanted) void look();
  }, [wanted, path, look]); // the path: a key may have been added or tested in Settings
  // or in another tab. While somebody else is signed in, the first person can be back there: then it asks who is here, and looks for no key
  const other = !!me.user && !!person.current && me.user.id !== person.current.id;
  useComeBack(() => (person.current?.now === "other" ? refresh.current() : look()), wanted || other);

  useEffect(() => {
    const end = onKeyGoing(() => {
      looks.current++;
      const drawn = keeper.line().run;
      if (drawn) setStoppedHere(drawn.edition_id);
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
    if (!person.current) return "gone";
    const who = person.current.now === "same" ? await ask() : person.current.now;
    if (who === "unknown") return "no-answer";
    if (who !== "same") return REFUSED[who];
    if (!(await look()).saved) return person.current.now === "same" ? "no-key" : REFUSED[person.current.now];
    return (await keeper.ready()) ? "open" : "no-line";
  }, [ask, keeper, look]);

  const relay = useMemo<Relay>(() => ({ ...line, key, stoppedHere, someoneElse, ready, start: keeper.start }), [line, key, stoppedHere, someoneElse, ready, keeper]);
  return <RelayContext.Provider value={relay}>{children}</RelayContext.Provider>;
}
