"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, getBook, setLink, withLink, type BookDetail } from "@/lib/api";
import { isSiteOwner, useMe, whoIsHere } from "@/lib/me";
import { FEED, HIDDEN, SHARE } from "@/lib/words";

/** What is true of a manga that somebody wants to share, as far as the server has said it. */
export type Secret =
  | { at: "asking" }
  /** Everybody may read it: its normal link is the one to share. */
  | { at: "public" }
  | { at: "none" }
  /** `card`: the address of its picture; undefined while it is asked for, null when nobody could say. */
  | { at: "on"; link: string; card: string | null | undefined }
  /** Nobody could say. It can be asked again. */
  | { at: "unknown"; says: string }
  /** There is nothing to share any more. `stranger`: the person that the page behind is for is not here any more. */
  | { at: "over"; says: string; stranger?: true };

export const isKnown = ({ at }: Secret) => at !== "over" && at !== "unknown";
const isGone = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 401);

/**
 * The secret link of a private manga of one's own: read when the menu opens, made and turned off by a press only. It lives in this state and nowhere else.
 * The server has the last word: when a press is refused, or its answer is lost, the book is read again, so that a link that may be dead is never shown as a
 * good one. `onChange`: something is not as the page behind has it. It is not called for what ends the menu or could not be said: the page may turn into
 * another one then, and take the menu along before its words were read. Whoever closes the menu calls it for those.
 */
export function useSecretLink(book: Pick<BookDetail, "id" | "visibility">, onChange?: () => void) {
  const me = useMe();
  const [now, setNow] = useState<Secret>({ at: book.visibility === "public" ? "public" : "asking" });
  const [busy, setBusy] = useState<"make" | "off" | null>(null);
  /** A press that did not work: the link is as it was. */
  const [problem, setProblem] = useState<string | null>(null);
  /** For a screen reader: a press that worked. */
  const [told, setTold] = useState("");
  const sending = useRef(false);

  async function look(): Promise<Secret> {
    try {
      const found = await getBook(book.id);
      if (!found.mine) return { at: "over", says: SHARE.signedOut, stranger: true };
      if (found.hidden) return { at: "over", says: HIDDEN[isSiteOwner(me) ? "siteOwnersOwn" : "maker"].title };
      if (found.visibility === "public") return { at: "public" };
      return found.link ? { at: "on", link: found.link, card: undefined } : { at: "none" };
    } catch (e) {
      // a private manga is not there for a stranger either, and the session may have ended
      const who = isGone(e) ? await whoIsHere(me.user?.id ?? "") : "unknown";
      if (who === "unknown") return { at: "unknown", says: SHARE.notKnown };
      return who === "same" ? { at: "over", says: FEED.gone } : { at: "over", says: SHARE.signedOut, stranger: true };
    }
  }

  const ask = async (pressed: boolean) => {
    setNow({ at: "asking" });
    setProblem(null);
    const found = await look();
    setNow(found);
    if (pressed ? isKnown(found) : found.at === "public") onChange?.();
  };
  useEffect(() => {
    if (now.at === "asking") void ask(false);
    // once, when the menu opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const unnamed = now.at === "on" && now.card === undefined ? now.link : null;
  useEffect(() => {
    if (!unnamed) return;
    let left = false;
    withLink(unnamed)
      .whose()
      .then(
        ({ card }) => !left && setNow({ at: "on", link: unnamed, card }),
        // turned off since the book was read
        (e) => !left && setNow(isGone(e) ? { at: "unknown", says: SHARE.notKnown } : { at: "on", link: unnamed, card: null }),
      );
    return () => void (left = true);
  }, [unnamed]);

  const put = async (on: boolean) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(on ? "make" : "off");
    setProblem(null);
    setTold("");
    let found: Secret;
    try {
      const { link, card } = await setLink(book.id, on);
      found = link ? { at: "on", link, card } : { at: "none" };
    } catch {
      found = await look();
      if (found.at === "unknown") found = { at: "unknown", says: SHARE.unclear };
    }
    sending.current = false;
    setBusy(null);
    setNow(found);
    if (found.at === (on ? "on" : "none")) setTold(on ? SHARE.toldMade : SHARE.toldOff);
    else if (found.at === (on ? "none" : "on")) setProblem(on ? SHARE.notMade : SHARE.notOff);
    if (isKnown(found)) onChange?.();
  };

  return { now, busy, problem, told, again: () => void ask(true), make: () => void put(true), turnOff: () => void put(false) };
}
