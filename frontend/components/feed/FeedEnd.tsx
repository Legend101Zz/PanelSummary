"use client";

import type { ReactNode } from "react";
import type { FeedItem } from "@/lib/api";
import { useMe, useSignedIn } from "@/lib/me";
import { FEED, shelfButton } from "@/lib/words";
import { makeSlot } from "@/components/shell/nav";
import { Burst, Button, PlusIcon, Sfx, ShelfIcon } from "@/components/ui";
import { PageThumb } from "./pageArt";
import styles from "./feed.module.css";

/** One sentence in the middle of the screen, and the way on from it. */
export function FeedNote({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={styles.note}>
      <span aria-hidden="true" className={styles.ground} />
      <h1 className={styles.noteTitle} tabIndex={-1} data-focus="">
        {title}
      </h1>
      <div className={styles.ways}>{children}</div>
    </div>
  );
}

/** "Make your own manga" is offered to the person who can, and to a guest who could after signing in, as in the rail (makeSlot). */
function MakeButton() {
  return (
    <Button variant="primary" size="lg" href="/upload" iconStart={<PlusIcon size={22} />}>
      {FEED.make}
    </Button>
  );
}
function ShelfButton({ main }: { main: boolean }) {
  const signedIn = useSignedIn();
  return (
    <Button variant={main ? "primary" : "secondary"} size="lg" href="/shelf" iconStart={<ShelfIcon size={22} />}>
      {shelfButton(signedIn)}
    </Button>
  );
}

/** There is no public manga at all. */
export function FeedEmpty() {
  return <FeedNote title={FEED.empty}>{makeSlot(useMe()) === "shown" ? <MakeButton /> : <ShelfButton main />}</FeedNote>;
}

/** After the last manga. `read`: the last ones of this visit, each on the page where the person left it. They come from memory: nothing about them is kept or sent. */
export function FeedEnd({ read }: { read: { item: FeedItem; page: number }[] }) {
  const make = makeSlot(useMe()) === "shown";
  return (
    <div className={styles.end}>
      <span aria-hidden="true" className={styles.ground} />
      <div className={styles.finBox}>
        <Burst size={1500} className={styles.finBurst} />
        <Sfx text="FIN" size={180} tilt={-6} className={styles.fin} />
      </div>
      <h1 className={styles.endTitle} tabIndex={-1} data-focus="">
        {FEED.end}
      </h1>
      <p className={styles.endLine}>
        {FEED.endLine} <span className={styles.endMore}>{FEED.endMore}</span>
      </p>
      <div className={styles.ways}>
        {make ? <MakeButton /> : null}
        <ShelfButton main={!make} />
      </div>
      {read.length ? (
        <div className={styles.today}>
          <p className={styles.label}>{FEED.readToday}</p>
          <div className={styles.todayPages}>
            {read.map(({ item, page }) => (
              <PageThumb key={item.book_id} item={item} page={page} label={`${item.title}, page ${page}`} />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
