"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getMe, type FreeState } from "@/lib/api";
import { usePoll } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { FREE_ASK_MS } from "./freeLogic";

/**
 * The numbers of a member's free pages on the book page. The app asks who is signed in once, when it opens; a run uses pages up after that. So
 * this page asks again when it was opened from another page of the app, when a run on it ends, and when `ask` is called (a refused press, a reason
 * that ended). Until an answer is here the numbers are not known (null) and no sentence has one: an old number is never shown. A question that
 * fails leaves them unknown, says nothing about being offline, and is asked again until it is answered. Nobody but a member who may draw this book asks: `member` is false for the
 * site owner, and for the reader of a book of somebody else.
 *
 * The answer also says who is signed in now. Somebody else than the app thinks (another account signed in in another tab): the app asks again, so
 * that the site owner is not taken for a member.
 */
export function useFree(member: boolean, active: boolean): { state: FreeState | null; ask: () => void } {
  const me = useMe();
  // undefined: the app's own answer counts (it came after this page opened)
  const [asked, setAsked] = useState<FreeState | null | undefined>(() => (me.status === "ready" ? null : undefined));
  const [failed, setFailed] = useState(false);
  const count = useRef(0);
  const app = useRef(me);
  app.current = me;
  const ask = useCallback(() => {
    const mine = ++count.current;
    return getMe().then(
      (a) => {
        if (mine !== count.current) return;
        setAsked(a.free ?? null);
        setFailed(false);
        if (a.user?.id !== app.current.user?.id) void app.current.refresh();
      },
      () => {
        if (mine === count.current) setFailed(true);
      },
    );
  }, []);
  usePoll(ask, FREE_ASK_MS, member && failed);
  const opened = useRef(false);
  useEffect(() => {
    if (!member || opened.current) return;
    opened.current = true;
    if (asked === null) ask();
  }, [member, asked, ask]);
  // the run has ended: before the page is drawn, the number from before the run is dropped
  const ran = useRef(false);
  useLayoutEffect(() => {
    if (ran.current && !active && member) {
      setAsked(null);
      ask();
    }
    ran.current = active;
  }, [active, member, ask]);
  return { state: member ? (asked === undefined ? (me.free ?? null) : asked) : null, ask };
}
