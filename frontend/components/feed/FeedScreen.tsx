"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { FeedItem } from "@/lib/api";
import { useReducedMotion } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { keepMark, withoutMark } from "@/lib/pendingSave";
import { FEED } from "@/lib/words";
import { FLIP_EASING } from "@/components/book/flip";
import { ArrowDownIcon, ArrowUpIcon, Button, IconButton, RetryIcon } from "@/components/ui";
import { translateOf } from "@/components/ui/paidGuard";
import { FeedCard } from "./FeedCard";
import { FeedEmpty, FeedEnd, FeedNote } from "./FeedEnd";
import { cardAfter, feedHref, holdsArt, pageShown, readFeedPlace, wantsMore } from "./feedLogic";
import { FeedSkeleton } from "./FeedSkeleton";
import { FeedTop } from "./FeedTop";
import { SaveButton } from "./SaveButton";
import { useFeed } from "./useFeed";
import { useKeys } from "./useKeys";
import { useSaves } from "./useSaves";
import { FADE_MS } from "./usePageDrag";
import styles from "./feed.module.css";

/** The slide to the next manga, when a key, a button or a notch of the wheel moves the list. A finger or a trackpad moves it by the browser's own scrolling. */
const SLIDE_MS = 280;
/** The address follows the card and the page after this rest. */
const REST_MS = 300;

/**
 * The feed: every public manga, one to a screen. The list scrolls in its own box and snaps to its slots, which are all as high as the box. The slots
 * are counted, not named after their manga: the last one is what comes after the list (loading, could not be loaded, the end), and when more manga
 * arrive the next one takes that very place, so nothing moves under a finger. Only the slot on the screen and its two neighbours hold anything.
 */
export function FeedScreen() {
  const search = useSearchParams().toString();
  const { items, cursor, hasNewer, state, open, more, retry } = useFeed();
  const me = useMe();
  const reduced = useReducedMotion();
  const [current, setCurrent] = useState(0);
  // both live as long as this screen: nothing about what a person reads is stored or sent
  const [pages, setPages] = useState<Record<string, number>>({});
  const { saves, keep: keepSave, anew: savesAnew } = useSaves();
  const [seen, setSeen] = useState<FeedItem[]>([]);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const main = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const isGone = (i: FeedItem) => gone.has(i.book_id);
  const pageOf = (i: FeedItem) => pageShown(i, pages[i.book_id]);
  const here = items[current];
  const card = here && !isGone(here) ? here : null;

  // ---- the address: read when it changes from outside (the first load, Back, a link to the feed), written when the card or the page has rested
  const address = useRef<string | null>(null);
  const after = useRef<string | null>(null);
  const openAt = useCallback(
    (from: string) => {
      address.current = from;
      const { book, page, after: past } = readFeedPlace(from);
      after.current = past ? book : null;
      if (book) setPages((p) => ({ ...p, [book]: page }));
      setGone(new Set());
      savesAnew();
      setCurrent(0);
      open(book);
    },
    [open, savesAnew],
  );
  useEffect(() => {
    const from = withoutMark(window.location.search);
    if (from !== address.current) openAt(from);
  }, [search, openAt]);

  // the address asked for the manga after a book: the list starts with that book, and stands on the next one
  useLayoutEffect(() => {
    if (!after.current || !items.length) return;
    const to = cardAfter(items, after.current);
    after.current = null;
    list.current!.scrollTop = list.current!.querySelector<HTMLElement>(`[data-slot="${to}"]`)!.offsetTop;
    setCurrent(to);
  }, [items]);

  const href = card && feedHref(card.book_id, pageOf(card));
  const write = () => {
    if (!href || href === `/feed${address.current}`) return;
    window.history.replaceState(null, "", keepMark(href));
    address.current = withoutMark(window.location.search);
  };
  const writeNow = useRef(write);
  writeNow.current = write;
  useEffect(() => {
    const timer = window.setTimeout(() => writeNow.current(), REST_MS);
    return () => window.clearTimeout(timer);
  }, [href]);

  // ---- which card is on the screen
  useEffect(() => {
    const box = list.current!;
    const seenBy = new IntersectionObserver(
      // the place of the list now: what the observer saw can be a frame old, and a key may have moved the list since
      (entries) => entries.some((e) => e.intersectionRatio >= 0.6) && setCurrent(Math.round(box.scrollTop / box.clientHeight)),
      { root: box, threshold: 0.6 },
    );
    box.querySelectorAll("[data-slot]").forEach((slot) => seenBy.observe(slot));
    return () => seenBy.disconnect();
  }, [items.length]);
  useEffect(() => {
    if (card) setSeen((s) => [...s.filter((i) => i.book_id !== card.book_id), card].slice(-3));
  }, [card]);
  useEffect(() => {
    if (wantsMore(current, items.length, cursor)) more();
  }, [current, items.length, cursor, more]);

  // ---- to another card by a key or a button: the list is there at once, and what is in it slides into place
  const go = (to: number) => {
    const box = list.current!;
    const slot = box.querySelector<HTMLElement>(`[data-slot="${to}"]`);
    if (!slot) return;
    const moving = box.querySelector(`[data-slot="${current}"] > *`);
    const from = slot.offsetTop - box.scrollTop + (moving ? translateOf(getComputedStyle(moving).transform).y : 0);
    box.scrollTop = slot.offsetTop;
    flushSync(() => setCurrent(to));
    // pressed again and again: never further away than the next card, which is all that is drawn
    const start = Math.max(-slot.offsetHeight, Math.min(slot.offsetHeight, from));
    for (const el of box.querySelectorAll("[data-slot] > *")) {
      el.getAnimations().forEach((a) => a.cancel());
      if (reduced) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS });
      else el.animate([{ transform: `translateY(${start}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: FLIP_EASING });
    }
  };
  const canPrevious = current > 0 || hasNewer;
  const previous = () => {
    if (current > 0) return go(current - 1);
    if (!hasNewer) return;
    window.history.replaceState(null, "", "/feed");
    openAt("");
  };
  const next = () => go(current + 1);
  useKeys(true, { ArrowUp: previous, ArrowDown: next });

  // Tab ends a slide. The browser scrolls to what gets the focus, and it would look for a card that still slides where it is drawn, not where it stands.
  useEffect(() => {
    const onTab = (e: KeyboardEvent) => {
      if (e.key === "Tab") list.current!.querySelectorAll("[data-slot] > *").forEach((el) => el.getAnimations().forEach((a) => a.finish()));
    };
    window.addEventListener("keydown", onTab);
    return () => window.removeEventListener("keydown", onTab);
  }, []);

  // A mouse wheel moves by notches, each far less than half a card, so the browser would snap the list back to where it was: here one notch is one
  // manga. A trackpad begins with small steps; it keeps the browser's own scrolling.
  const byWheel = useRef(go);
  byWheel.current = (by) => go(current + by);
  useEffect(() => {
    const box = list.current!;
    let last = -Infinity;
    let moved = -Infinity;
    let notched = false;
    const onWheel = (e: WheelEvent) => {
      if (e.timeStamp - last > 200) notched = e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50;
      last = e.timeStamp;
      if (!notched || e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      if (e.timeStamp - moved < SLIDE_MS) return;
      moved = e.timeStamp;
      byWheel.current(Math.sign(e.deltaY));
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, []);

  // ---- focus: what had it can be out of reach after a change (another card, a list that was opened anew). Then the card on the screen has it.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const had = focused.current;
    if (!had || (had.isConnected && !had.closest("[inert]"))) return;
    const to = list.current!.querySelector<HTMLElement>(`[data-slot="${current}"] [data-focus]`) ?? main.current!;
    to.focus({ preventScroll: true });
  });

  // ---- what comes after the list: null while more is on its way (also while we do not know who this is: the empty feed's button depends on it)
  const failed = state === "failed";
  const ending = failed ? (items.length || cursor ? FEED.nextFailed : FEED.failed) : cursor || state === "asking" ? null : items.length ? FEED.end : me.status === "loading" ? null : FEED.empty;
  const tail =
    ending === null ? (
      <FeedSkeleton />
    ) : failed ? (
      <FeedNote title={ending}>
        <Button variant="primary" size="lg" iconStart={<RetryIcon size={22} />} onClick={retry}>
          {FEED.retry}
        </Button>
      </FeedNote>
    ) : items.length ? (
      <FeedEnd read={seen.filter((i) => !isGone(i)).map((item) => ({ item, page: pageOf(item) }))} />
    ) : (
      <FeedEmpty />
    );
  const loading = !items.length && ending === null;
  const waiting = !here && !loading && ending === null;
  const says = loading ? "Loading the feed" : card ? `${card.title}, made by @${card.owner_handle}` : here ? FEED.gone : ending;

  return (
    <main
      id="main"
      ref={main}
      tabIndex={-1}
      className={styles.screen}
      aria-busy={loading || undefined}
      onFocusCapture={(e) => (focused.current = e.target)}
      onBlurCapture={() => (focused.current = null)}
      onClickCapture={write} // a link may leave this page, and Back returns to the address as it stands then
    >
      <p role="status" className="sr-only">
        {says}
      </p>
      <FeedTop>
        {canPrevious ? <IconButton label={FEED.previous} icon={<ArrowUpIcon size={20} />} className={styles.topPrevious} onClick={previous} /> : null}
        {card || waiting ? (
          <Button variant="quiet" size="sm" iconEnd={<ArrowDownIcon size={18} />} disabled={waiting} onClick={next}>
            {FEED.next}
          </Button>
        ) : null}
      </FeedTop>
      <div ref={list} className={styles.list}>
        {card || waiting ? (
          <div className={styles.switcher}>
            <div className={styles.switcherBox}>
              <IconButton label={FEED.previous} icon={<ArrowUpIcon size={24} />} aria-disabled={!canPrevious || undefined} onClick={previous} />
              <IconButton label={FEED.next} icon={<ArrowDownIcon size={24} />} aria-disabled={waiting || undefined} onClick={next} />
            </div>
          </div>
        ) : null}
        {Array.from({ length: items.length + 1 }, (_, i) => {
          const item = items[i];
          return (
            <div key={i} data-slot={i} className={styles.slot}>
              {!holdsArt(i, current) ? null : item && !isGone(item) ? (
                <FeedCard
                  key={item.book_id}
                  item={item}
                  current={i === current}
                  page={pageOf(item)}
                  onPage={(page) => setPages((p) => ({ ...p, [item.book_id]: page }))}
                  save={
                    <SaveButton
                      bookId={item.book_id}
                      saved={saves[item.book_id] ?? item.saved}
                      mine={item.mine}
                      bookHref={`/books/${item.book_id}`}
                      next={feedHref(item.book_id, pageOf(item))}
                      current={i === current}
                      onChange={(saved) => keepSave(item.book_id, saved)}
                    />
                  }
                  next={items[i + 1] && !isGone(items[i + 1]) ? items[i + 1] : null}
                  onNext={next}
                  onGone={() => setGone((g) => new Set(g).add(item.book_id))}
                />
              ) : (
                <div className={styles.fill} inert={i !== current}>
                  {item ? (
                    <FeedNote title={FEED.gone}>
                      <Button variant="primary" size="lg" iconStart={<ArrowDownIcon size={22} />} onClick={next}>
                        {FEED.next}
                      </Button>
                    </FeedNote>
                  ) : (
                    tail
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </main>
  );
}
