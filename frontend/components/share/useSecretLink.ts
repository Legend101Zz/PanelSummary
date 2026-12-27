"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, askSecret, setLink, withLink, type BookDetail } from "@/lib/api";
import { useComeBack } from "@/lib/hooks";
import { isSiteOwner, useMe, whoIsHere } from "@/lib/me";
import { SHARE_MENU } from "@/lib/shareWords";
import { FEED, HIDDEN } from "@/lib/words";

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
/** So long "Turn it off" keeps a person in the menu. The press can still come true after it. */
export const OFF_WAIT_MS = 10_000;
/** The links that are being turned off, by manga. The menu can be left meanwhile and opened again: a look would still find such a link, and show it as a good one. */
const ending = new Map<string, Promise<void>>();

/**
 * The secret link of a private manga of one's own: read when the menu opens, made and turned off by a press only. It lives in this state and nowhere else. The
 * server has the last word: when a press is refused, or its answer is lost, the book is read again, so that a link that may be dead is never shown as a good
 * one; so it is when the page behind has the manga as private, or as public, all of a sudden, and when the person comes back from another window, where they
 * may have changed it. "Turn it off" keeps the menu open for OFF_WAIT_MS at most; then nobody can say yet, and the server is asked. While Keep private is on
 * its way (`turning`) nobody knows, and nothing is offered. `onChange`: something is not as the page behind has it. It is not called for what ends the menu or
 * could not be said: the page may turn into another one then, and take the menu along before its words were read. Whoever closes the menu calls it for those.
 */
export function useSecretLink(book: Pick<BookDetail, "id" | "visibility" | "mine" | "turning">, onChange?: () => void) {
  const me = useMe();
  /** What the page behind has it for; null: nobody can say yet. */
  const given = book.turning ? null : book.visibility;
  const [now, setNow] = useState<Secret>({ at: given === "public" ? "public" : "asking" });
  const [busy, setBusy] = useState<"make" | "off" | null>(null);
  /** A press that did not work: the link is as it was. */
  const [problem, setProblem] = useState<string | null>(null);
  /** For a screen reader: a press that worked. */
  const [told, setTold] = useState("");
  const sending = useRef(false);
  /** The last question or press: the answer to one from before it counts no more. */
  const last = useRef(0);

  /** `notYet`: the link is still on, but it is being turned off. What is true comes when that is over. */
  async function look(notYet?: () => void): Promise<Secret> {
    try {
      const going = ending.get(book.id);
      let found = await askSecret(book.id);
      if (found.link && going) {
        notYet?.();
        await going;
        found = await askSecret(book.id);
      }
      if (book.mine && !found.mine) return { at: "over", says: SHARE_MENU.signedOut, stranger: true };
      if (found.hidden) return { at: "over", says: HIDDEN[isSiteOwner(me) ? "siteOwnersOwn" : "maker"].title };
      if (found.visibility === "public") return { at: "public" };
      if (!found.mine) return { at: "over", says: FEED.gone }; // the site owner reads it still, and shares it with nobody
      return found.link ? { at: "on", link: found.link, card: undefined } : { at: "none" };
    } catch (e) {
      // a private manga is not there for a stranger either, and the session may have ended
      const who = isGone(e) ? await whoIsHere(me.user?.id ?? "") : "unknown";
      if (who === "unknown") return { at: "unknown", says: SHARE_MENU.notKnown };
      return who === "same" ? { at: "over", says: FEED.gone } : { at: "over", says: SHARE_MENU.signedOut, stranger: true };
    }
  }

  /** Whether the page behind takes a private manga for a public one, or the other way round. */
  const isNews = (found: Secret) => isKnown(found) && (found.at === "public") !== (given === "public");
  const ask = async (pressed: boolean) => {
    const mine = ++last.current;
    setNow({ at: "asking" });
    setProblem(null);
    const found = await look(() => mine === last.current && setNow({ at: "unknown", says: SHARE_MENU.notYet }));
    if (mine !== last.current) return;
    setNow(found);
    if (pressed ? isKnown(found) : isNews(found)) onChange?.();
  };
  // the page behind has news: what stood here is taken away in this very draw, not after a look at it
  const [was, setWas] = useState(given);
  if (given !== was) {
    setWas(given);
    if (!busy && (!given || (now.at === "public") !== (given === "public"))) setNow({ at: "asking" });
  }
  useEffect(() => {
    if (sending.current) return; // its answer says what is true
    if (!given) last.current++;
    else if (now.at === "asking") void ask(false);
    // when the menu opens, and with each news
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [given]);

  useComeBack(
    async () => {
      if (sending.current) return;
      const mine = ++last.current;
      const found = await look();
      // nobody could say: what was read last stands
      if (mine !== last.current || found.at === "unknown") return;
      if (found.at === now.at && (found.at !== "on" || found.link === (now as typeof found).link)) return;
      setNow(found);
      setProblem(null);
      setTold(now.at === "on" && found.at === "none" ? SHARE_MENU.toldOff : "");
      if (isKnown(found)) onChange?.();
    },
    // a manga of somebody else can't become a private one of one's own
    !!given && now.at !== "asking" && now.at !== "over" && book.mine,
  );

  const unnamed = now.at === "on" && now.card === undefined ? now.link : null;
  useEffect(() => {
    if (!unnamed) return;
    let left = false;
    withLink(unnamed)
      .whose()
      .then(
        ({ card }) => !left && setNow({ at: "on", link: unnamed, card }),
        // turned off since the book was read
        (e) => !left && setNow(isGone(e) ? { at: "unknown", says: SHARE_MENU.notKnown } : { at: "on", link: unnamed, card: null }),
      );
    return () => void (left = true);
  }, [unnamed]);

  const put = async (on: boolean) => {
    if (sending.current) return;
    sending.current = true;
    const mine = ++last.current;
    setBusy(on ? "make" : "off");
    setProblem(null);
    setTold("");
    const sent = setLink(book.id, on);
    const ends = () => void ending.delete(book.id);
    if (!on) ending.set(book.id, sent.then(ends, ends));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((come) => {
      if (!on) timer = setTimeout(come, OFF_WAIT_MS, "late"); // Make keeps nobody
    });
    const plain = sent.then(
      ({ link, card }): Secret => (link ? { at: "on", link, card } : { at: "none" }),
      () => null, // refused, or lost
    );
    let found = (await Promise.race([plain, late])) ?? (await Promise.race([look(), late]));
    clearTimeout(timer);
    sending.current = false;
    setBusy(null);
    if (found === "late") {
      setNow({ at: "unknown", says: SHARE_MENU.notYet });
      found = await look();
      if (mine !== last.current) return; // asked again meanwhile
    }
    if (found.at === "unknown") found = { at: "unknown", says: SHARE_MENU.unclear };
    setNow(found);
    if (found.at === (on ? "on" : "none")) setTold(on ? SHARE_MENU.toldMade : SHARE_MENU.toldOff);
    else if (found.at === (on ? "none" : "on")) setProblem(on ? SHARE_MENU.notMade : SHARE_MENU.notOff);
    if (isKnown(found)) onChange?.();
  };

  return { now, busy, problem, told, again: () => void ask(true), make: () => void put(true), turnOff: () => void put(false) };
}
