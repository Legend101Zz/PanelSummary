import type { ReactNode } from "react";
import type { OwnKeyStart, Range } from "@/lib/api";
import { CHANGE_IN_SETTINGS, DRAW_WITH, OWN_KEY } from "@/lib/words";
import { BrowserIcon, Button, ClockIcon, CoinsIcon, KeyIcon, PagesIcon, TextLink, formatUsd } from "@/components/ui";
import { FreeReason, type FreeView } from "./FreePages";
import type { FreeBlock } from "./freeLogic";
import { AddKeyButton, KEY_SETTINGS, NoKeyLine } from "./OwnKeyRun";
import page from "./Book.module.css";
import styles from "./FreePages.module.css";

/** The estimate of a manga on the person's own key: who sends the bill, how much it is about, and what the drawing takes of their connection. */
export function OwnEstimate({ tab, money, spent = 0, pages, time, mb }: { tab: string; money: Range | null; spent?: number; pages?: Range; time?: { first_page: Range; total: Range }; mb?: number }) {
  return (
    <section aria-label={tab} className={styles.estimate} data-own-estimate="">
      <span className={styles.tab} aria-hidden="true">
        {tab}
      </span>
      <ul className={styles.rows}>
        <li>
          <KeyIcon size={22} />
          <span>
            <b>{OWN_KEY.estimate.title}</b> {money ? OWN_KEY.estimate.bills(money) : null}
          </span>
        </li>
        {spent > 0 ? (
          <li>
            <CoinsIcon size={22} />
            <span>{OWN_KEY.soFar(formatUsd(spent))}</span>
          </li>
        ) : null}
        {pages ? (
          <li>
            <PagesIcon size={22} />
            <span>{OWN_KEY.estimate.pages(pages)}</span>
          </li>
        ) : null}
        {time ? (
          <li>
            <ClockIcon size={22} />
            <span>{OWN_KEY.estimate.time(time.first_page, time.total)}</span>
          </li>
        ) : null}
        {mb ? (
          <li>
            <BrowserIcon size={22} />
            <span>{OWN_KEY.estimate.data(mb)}</span>
          </li>
        ) : null}
      </ul>
      <p className={styles.foot}>{OWN_KEY.estimate.foot}</p>
    </section>
  );
}

/** The longest one, invisible: it holds the height of the box while the real one is on its way. Its numbers are of nothing. */
export function OwnEstimateGhost({ className }: { className?: string }) {
  return (
    <div className={className} aria-hidden="true" data-reserve="estimate">
      <OwnEstimate tab="" money={{ low: 0, high: 10 }} pages={{ low: 10, high: 20 }} time={{ first_page: { low: 1, high: 10 }, total: { low: 10, high: 60 } }} mb={100} />
    </div>
  );
}

/** "Draw with ...": who pays for the next manga, where there is a choice. */
export function WhoDraws({ who }: { who: string }) {
  return (
    <p className={styles.who}>
      <span className={styles.kick}>{DRAW_WITH}</span> <b>{who}</b>{" "}
      <TextLink href={KEY_SETTINGS} className={styles.change}>
        {CHANGE_IN_SETTINGS}
      </TextLink>
    </p>
  );
}

/** A new manga on the person's own key: what the page knows before the press. */
export interface OwnBefore {
  /** Null: there is no estimate for this book, and the sentence stands without numbers. */
  start: OwnKeyStart | null | undefined;
  door: "open" | "wait" | "no-key" | FreeBlock;
  /** The way without a key of their own, for this manga only; null when it is not open (no free page is left). */
  instead: { label: string; onPress: () => void } | null;
  /** The reason is the answer to a press. */
  said: boolean;
}

/** What stands under the estimate: the button (`told` before it), or what is in its place. `main`: this is the page's one orange control (not on the Continue card). */
export function OwnStart({ before, view, told, button, main = true }: { before: OwnBefore; view: Pick<FreeView, "now">; told: ReactNode; button: ReactNode; main?: boolean }) {
  const { door } = before;
  return (
    <div className={page.freeStart}>
      <WhoDraws who={OWN_KEY.who} />
      {door === "no-key" ? (
        <>
          <NoKeyLine />
          <div className={page.actions}>
            <AddKeyButton main={main} />
            {before.instead ? (
              <Button variant="secondary" size="lg" onClick={before.instead.onPress}>
                {before.instead.label}
              </Button>
            ) : null}
          </div>
        </>
      ) : typeof door === "object" ? (
        <FreeReason block={door} view={{ state: null, block: door, now: view.now, said: before.said }} />
      ) : (
        <div className={door === "wait" ? page.freeStartHold : page.freeStart} aria-hidden={door === "wait" || undefined} data-reserve={door === "wait" ? "generate" : undefined}>
          {told}
          {door === "wait" ? button ? <span className={page.ctaHold} /> : null : button}
        </div>
      )}
    </div>
  );
}
