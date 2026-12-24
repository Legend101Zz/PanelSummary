"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FeedItem } from "@/lib/api";
import { useReducedMotion } from "@/lib/hooks";
import { isSiteOwner, useMe } from "@/lib/me";
import { keepMark, withoutMark } from "@/lib/pendingSave";
import { FEED } from "@/lib/words";
import { ShareButton, canShare } from "@/components/share/ShareButton";
import type { ShareSubject } from "@/components/share/ShareMenu";
import { ArrowDownIcon, ArrowUpIcon, Button, IconButton, RetryIcon } from "@/components/ui";
import { CardMenu } from "./CardMenu";
import { FeedCard } from "./FeedCard";
import { FeedEmpty, FeedEnd, FeedNote } from "./FeedEnd";
import { cardAfter, feedHref, holdsArt, pageShown, readFeedPlace, wantsMore } from "./feedLogic";
import { FeedSkeleton } from "./FeedSkeleton";
import { FeedTop } from "./FeedTop";
import { SaveButton } from "./SaveButton";
import { useFeed } from "./useFeed";
import { useKeys } from "./useKeys";
import { useSaves } from "./useSaves";
import { useSlots } from "./useSlots";
import styles from "./feed.module.css";

/** The address follows the card and the page after this rest. */
const REST_MS = 300;

/** A card as the share menu wants it: what is in the feed is public. `fileNames`: the person may be the site owner, who is told the name of a file where others read "Untitled book". */
const asShared = (item: FeedItem, fileNames: boolean): ShareSubject => ({ id: item.book_id, title: item.title, title_for_others: item.title_for_others, can_edit: item.mine || fileNames, author: item.author, owner_handle: item.owner_handle, visibility: "public", mine: item.mine, feed_edition_id: item.edition_id });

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
  const leave = (i: FeedItem) => setGone((g) => new Set(g).add(i.book_id));
  const pageOf = (i: FeedItem) => pageShown(i, pages[i.book_id]);
  const here = items[current];
  const card = here && !isGone(here) ? here : null;

  // ---- the address: read when it changes from outside (the first load, Back, a link to the feed), written when the card or the page has rested
  const address = useRef<string | null>(null);
  const after = useRef<string | null>(null);
  const leaving = useRef(false);
  const openAt = useCallback(
    (from: string) => {
      address.current = from;
      const { book, page, after: past } = readFeedPlace(from);
      after.current = past ? book : null;
      if (book) setPages((p) => ({ ...p, [book]: page }));
      setGone(new Set());
      savesAnew();
      setCurrent(0);
      // at once: when the answer is there before the browser draws again, it never sees the empty list, and keeps the place of the card before
      list.current!.scrollTop = 0;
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

  // past the last manga (and on one that is gone) it is the one before: Back and a new load come to where the person was
  const stood = card ?? items.slice(0, current).findLast((i) => !isGone(i));
  const href = stood && feedHref(stood.book_id, pageOf(stood));
  const write = () => {
    if (leaving.current || !href || href === `/feed${address.current}`) return;
    window.history.replaceState(null, "", keepMark(href));
    address.current = withoutMark(window.location.search);
  };
  const writeNow = useRef(write);
  writeNow.current = write;
  useEffect(() => {
    const timer = window.setTimeout(() => writeNow.current(), REST_MS);
    return () => window.clearTimeout(timer);
  }, [href]);
  // A press on a link: the address is written at once, for Back returns to it, and then no more when the link leaves the feed. Next gives up a
  // navigation that is on its way when the address is written.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      writeNow.current();
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (link && link.target !== "_blank" && link.protocol !== "mailto:" && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) leaving.current = link.pathname !== window.location.pathname;
    };
    // back from another site the browser may bring this page back as it was left
    const onShow = () => void (leaving.current = false);
    document.addEventListener("click", onClick, true);
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);

  const go = useSlots(list, items.length, current, setCurrent, reduced);
  useEffect(() => {
    if (card) setSeen((s) => [...s.filter((i) => i.book_id !== card.book_id), card].slice(-3));
  }, [card]);
  useEffect(() => {
    if (wantsMore(current, items.length, cursor)) more();
  }, [current, items.length, cursor, more]);

  const canPrevious = current > 0 || hasNewer;
  const previous = () => {
    if (current > 0) return go(current - 1);
    if (!hasNewer || leaving.current) return;
    window.history.replaceState(null, "", "/feed");
    openAt("");
  };
  const next = () => go(current + 1);
  useKeys(true, { ArrowUp: previous, ArrowDown: next });

  // ---- focus: what had it can be out of reach after a change (another card, a list that was opened anew). Then the card on the screen has it.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const had = focused.current;
    if (!had || (had.isConnected && !had.closest("[inert]"))) return;
    const to = list.current!.querySelector<HTMLElement>(`[data-slot="${current}"] [data-focus]`) ?? main.current!;
    to.focus({ preventScroll: true });
  });

  const again = () => {
    if (me.status === "offline") void me.refresh();
    retry();
  };

  // ---- what comes after the list: null while more is on its way (also while we do not know who this is: the empty feed's button depends on it)
  const failed = state === "failed";
  const ending = failed ? (items.length || cursor ? FEED.nextFailed : FEED.failed) : cursor || state === "asking" ? null : items.length ? FEED.end : me.status === "loading" ? null : FEED.empty;
  const tail =
    ending === null ? (
      <FeedSkeleton />
    ) : failed ? (
      <FeedNote title={ending}>
        <Button variant="primary" size="lg" iconStart={<RetryIcon size={22} />} onClick={again}>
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
  const says = loading ? "Loading the feed" : card ? `${card.title}, made by @${card.owner_handle}` : here ? FEED.gone : (ending ?? "Loading the next manga");

  return (
    <main
      id="main"
      ref={main}
      tabIndex={-1}
      className={styles.screen}
      aria-busy={loading || undefined}
      onFocusCapture={(e) => (focused.current = e.target)}
      onBlurCapture={() => (focused.current = null)}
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
                  share={canShare({ visibility: "public", mine: item.mine }) ? <ShareButton book={asShared(item, me.status !== "ready" || isSiteOwner(me))} page={pageOf(item)} className={styles.share} /> : null}
                  menu={item.mine ? undefined : <CardMenu bookId={item.book_id} current={i === current} onGone={() => leave(item)} />}
                  next={items[i + 1] && !isGone(items[i + 1]) ? items[i + 1] : null}
                  onNext={next}
                  onGone={() => leave(item)}
                />
              ) : (
                <div data-fill="" className={styles.fill} inert={i !== current}>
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
