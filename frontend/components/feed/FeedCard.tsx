"use client";

import { useLinkStatus } from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { loadPage, type FeedItem } from "@/lib/api";
import { useMedia, useReducedMotion } from "@/lib/hooks";
import { FEED } from "@/lib/words";
import { FLIP_EASING } from "@/components/book/flip";
import { SvgPage } from "@/components/SvgPage";
import { authorLine, spineColour } from "@/components/shelf/spine";
import { BookIcon, Burst, Button, ChevronLeftIcon, ChevronRightIcon, DotsIcon, IconButton, RetryIcon, Skeleton, SwipeIcon } from "@/components/ui";
import { turned } from "./feedLogic";
import { PageTicks } from "./PageTicks";
import { PageThumb, usePageArt } from "./pageArt";
import { FADE_MS, TURN_MS, usePageDrag } from "./usePageDrag";
import { useKeys } from "./useKeys";
import styles from "./feed.module.css";

export interface FeedCardProps {
  item: FeedItem;
  /** The card that is on the screen. The others wait beside it, out of reach. */
  current: boolean;
  /** The page it stands on: one of `item.pages`. */
  page: number;
  onPage: (page: number) => void;
  /** Save, or what stands in its place. */
  save?: ReactNode;
  /** Share, of the page on the card. */
  share?: ReactNode;
  /** What else can be done with it. */
  menu?: ReactNode;
  /** The manga after this one, when it is known. */
  next?: FeedItem | null;
  onNext?: () => void;
  /** The server says that this manga is not there (any more). */
  onGone?: () => void;
}

/** In the link: the book, or the dots of a button at work while the reader is on its way. It is not fetched ahead, so on a slow line that takes a while. */
function ReadIcon() {
  return useLinkStatus().pending ? <DotsIcon size={22} /> : <BookIcon size={22} />;
}

/** One manga of the feed: its page, to turn in place, and what it is. On a phone the words stand under the page, on a desktop beside it. */
export function FeedCard({ item, current, page, onPage, save, share, menu, next, onNext, onGone }: FeedCardProps) {
  const { svg, retry } = usePageArt(item.edition_id, page, onGone);
  const reduced = useReducedMotion();
  const roomForNext = useMedia("(min-width: 1151px)");
  const at = item.pages.indexOf(page);
  const count = item.pages.length;
  const author = authorLine(item.author);
  const where = `Page ${at + 1} of ${count}`;

  // the way the last turn went: the new page comes in from that side, and the page after it is fetched ahead (never before the first turn)
  const [way, setWay] = useState<-1 | 0 | 1>(0);
  const sheet = useRef<HTMLDivElement>(null);
  const can = (by: -1 | 1) => turned(item.pages, page, by) !== null;
  const turn = (by: -1 | 1) => {
    const to = turned(item.pages, page, by);
    if (to === null) return;
    setWay(by);
    onPage(to);
  };
  const shown = useRef(page);
  useLayoutEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    const from = reduced ? { opacity: 0 } : { opacity: 0.35, transform: `translateX(${36 * way}px)` };
    sheet.current?.animate([from, { opacity: 1, transform: "none" }], { duration: reduced ? FADE_MS : TURN_MS, easing: FLIP_EASING });
  }, [page, way, reduced]);
  useEffect(() => {
    const ahead = current && way ? turned(item.pages, page, way) : null;
    if (ahead !== null) loadPage(item.edition_id, ahead).catch(() => undefined);
  }, [current, way, page, item]);

  const drag = usePageDrag(sheet, reduced, can, turn);
  useKeys(current, { ArrowLeft: () => turn(-1), ArrowRight: () => turn(1) });

  return (
    <article className={styles.card} inert={!current}>
      <span aria-hidden="true" className={styles.ground} />
      <div className={styles.pageCol}>
        <Burst size={1500} className={styles.burst} />
        <div className={styles.stack}>
          <div role="group" tabIndex={0} aria-label={`${where}. Use the left and right arrow keys to turn.`} data-focus="" className={styles.surface} {...drag}>
            <div ref={sheet} className={styles.sheet}>
              {svg ? (
                <SvgPage svg={svg} className={styles.art} />
              ) : svg === undefined ? (
                <Skeleton className={styles.artLoading} />
              ) : (
                <div className={styles.artFailed} role="alert">
                  <p>{FEED.pageFailed}</p>
                  <Button
                    iconStart={<RetryIcon size={20} />}
                    onClick={(e) => {
                      e.currentTarget.closest<HTMLElement>("[data-focus]")?.focus({ preventScroll: true }); // this button goes away
                      retry();
                    }}
                  >
                    {FEED.retry}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className={styles.pager}>
          <IconButton label="Previous page" icon={<ChevronLeftIcon size={22} strokeWidth={2.4} />} aria-disabled={!can(-1) || undefined} onClick={() => turn(-1)} />
          <div className={styles.where}>
            <PageTicks count={count} at={at} />
            <p className={styles.whereLine}>
              <b aria-live="polite">{where}</b>
              {count > 1 ? (
                <span aria-hidden="true" className={styles.swipe}>
                  · <SwipeIcon size={14} /> swipe to turn
                </span>
              ) : null}
            </p>
          </div>
          <IconButton label="Next page" icon={<ChevronRightIcon size={22} strokeWidth={2.4} />} aria-disabled={!can(1) || undefined} onClick={() => turn(1)} />
        </div>
      </div>

      <aside aria-label="About this manga" className={styles.side}>
        <div className={styles.panel}>
          {author ? (
            <p className={styles.kicker}>
              <span aria-hidden="true" className={styles.swatch} data-colour={spineColour(item.book_id)} />
              Book by {author}
            </p>
          ) : null}
          <div className={styles.names}>
            <h1 className={styles.title} data-long={item.title.length > 24 || undefined} title={item.title}>
              {item.title}
            </h1>
            <p className={styles.maker}>
              <span aria-hidden="true" className={styles.letter}>
                {item.owner_handle[0]?.toUpperCase()}
              </span>
              {author ? <span className={styles.writer}>{author.split(" ").at(-1)} ·</span> : null}
              <span className={styles.made}>
                Made by <b>@{item.owner_handle}</b>
              </span>
            </p>
          </div>
          <p aria-hidden="true" className={styles.counter}>
            <span>Page</span>
            <b>{at + 1}</b>
            <span>of {count}</span>
          </p>
          <div className={styles.actions}>
            {/* not fetched ahead: that would tell the server which manga is on the screen */}
            <Button variant="primary" size="lg" href={`/books/${item.book_id}/read?edition=${item.edition_id}&page=${page}`} prefetch={false} accessibleName={`Read from page ${page}`} iconStart={<ReadIcon />} className={styles.read}>
              Read<span className={styles.fromPage}> from page {page}</span>
            </Button>
            {save || share || menu ? (
              <div className={styles.more}>
                {save}
                {share}
                {menu}
              </div>
            ) : null}
          </div>
          {next ? (
            <button type="button" className={styles.upNext} onClick={onNext}>
              <span className={styles.nextThumb}>{current && roomForNext ? <PageThumb item={next} page={next.pages[0]} /> : null}</span>
              <span className={styles.nextWords}>
                <span className={styles.label}>Up next</span> <b>{next.title}</b> <span className={styles.nextMaker}>made by @{next.owner_handle}</span>
              </span>
            </button>
          ) : null}
        </div>
        <div role="note" aria-label="Keyboard" className={styles.keys}>
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd>
          </span>
          <span>Previous or next manga</span>
          <span>
            <kbd>←</kbd> <kbd>→</kbd>
          </span>
          <span>Turn the page</span>
        </div>
      </aside>
    </article>
  );
}
