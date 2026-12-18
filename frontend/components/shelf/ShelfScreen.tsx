"use client";

import { useRouter } from "next/navigation";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, getEdition, isActive, listBooks, type LibraryBook } from "@/lib/api";
import { usePoll } from "@/lib/hooks";
import { Button, Notice, Skeleton, UploadIcon, cx } from "@/components/ui";
import { SHELF_LOAD_ERROR, limitsSentence, shelfIntro, type LimitValues } from "@/lib/words";
import { FirstRun } from "./FirstRun";
import { OfflineGate } from "./OfflineGate";
import { Plank, ShelfLabel, Stand, StandFrame } from "./Stand";
import { useServerStatus } from "./useServerStatus";
import stand from "./stand.module.css";
import styles from "./shelf.module.css";

const HAD_BOOKS_KEY = "ps.shelf-had-books";
/** Per-viewer convenience only: did this browser ever see books on the shelf? Without it, an unreachable server shows the first run. */
function readHadBooks(): boolean {
  try {
    return window.localStorage.getItem(HAD_BOOKS_KEY) === "1";
  } catch {
    return false;
  }
}
function writeHadBooks(had: boolean) {
  try {
    if (had) window.localStorage.setItem(HAD_BOOKS_KEY, "1");
    else window.localStorage.removeItem(HAD_BOOKS_KEY);
  } catch {
    /* the shelf works without it */
  }
}

/** Picking a volume up. Until the pick-up dialog exists (the next task), it opens the book page. Swap it here. */
function usePickVolume() {
  const router = useRouter();
  return useCallback((book: LibraryBook) => router.push(`/books/${book.id}`), [router]);
}

/** The shelf at /. With no books it is the empty shelf (same route, a page, not a redirect). */
export function ShelfScreen() {
  const [books, setBooks] = useState<LibraryBook[] | null>(null);
  const [error, setError] = useState<{ message: string; offline: boolean } | null>(null);
  const { status, refresh } = useServerStatus();
  const pick = usePickVolume();

  const load = useCallback(async () => {
    try {
      const list = await listBooks();
      // an edition that still runs: read its own page statuses, so the spine inks up with the pages drawn so far
      const live = await Promise.all(list.map((b) => (b.latest_edition && isActive(b.latest_edition.status) ? getEdition(b.latest_edition.id).catch(() => null) : null)));
      setBooks(
        list.map((b, i) => {
          const detail = live[i];
          if (!detail || !b.latest_edition) return b;
          return {
            ...b,
            latest_edition: {
              ...b.latest_edition,
              status: detail.status,
              page_total: detail.page_total || detail.pages.length,
              pages_accepted: detail.pages.filter((p) => p.status === "accepted").length,
            },
          };
        }),
      );
      writeHadBooks(list.length > 0);
      setError(null);
    } catch (e) {
      setError({ message: SHELF_LOAD_ERROR, offline: e instanceof ApiError && e.status === 0 });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const busy = !!books?.some((b) => b.status === "uploaded" || b.status === "parsing" || isActive(b.latest_edition?.status));
  // keep polling while the server cannot be reached: the band goes by itself when the next request works
  usePoll(load, 4000, busy || !!error?.offline);

  // the server cannot be reached and this browser never saw a book on the shelf: show the empty shelf with the offline band
  const unreachableFirstRun = books === null && !!error?.offline && !readHadBooks();
  if (books && books.length === 0) return <FirstRun status={status} onRefresh={refresh} />;
  if (unreachableFirstRun) return <FirstRun status={null} onRefresh={() => { refresh(); load(); }} />;
  if (books === null && !error) return <ShelfLoading />;

  return (
    <main id="main" className={styles.main}>
      {error?.offline ? (
        <div className={styles.full}>
          <OfflineGate onRetry={load} />
        </div>
      ) : null}
      {error && !error.offline ? (
        <div className={cx(styles.full, styles.block)}>
          <Notice tone="needs" role="alert" title={error.message} />
          <Button variant="secondary" size="sm" onClick={load}>
            Try again
          </Button>
        </div>
      ) : null}
      <ShelfHead volumes={books?.length ?? 0} limits={status?.limits} />
      <div className={styles.standCol}>
        {books ? <Stand books={books} onPick={pick} /> : null}
        {books ? <p className={styles.tapHint}>Tap a volume to pick it up.</p> : null}
      </div>
    </main>
  );
}

/**
 * The title column: "My shelf", the line, the limits, a plain "Add a book" (nothing on the full shelf is orange) and the keys.
 * On a desktop it stands right of the stand (B1); on a phone it is the 64 px header with the title and Add a book (B3ShelfPhone).
 * It comes first in the page, so the h1 is read first.
 */
function ShelfHead({ volumes, limits, loading = false }: { volumes: number; limits?: LimitValues; loading?: boolean }) {
  return (
    <header className={styles.head}>
      <h1 className={styles.h1}>My shelf</h1>
      {loading ? (
        <>
          <Skeleton shape="block" width="90%" height={18} className={styles.introSk} />
          <Skeleton shape="block" width="70%" height={18} className={styles.introSk} />
        </>
      ) : (
        <>
          <p className={styles.intro}>{shelfIntro(volumes)}</p>
          <p className={styles.limitsLine}>{limitsSentence(limits)}</p>
        </>
      )}
      <Button href="/upload" variant="secondary" size="lg" iconStart={<UploadIcon size={20} />} className={styles.addButton}>
        Add a book
      </Button>
      {loading ? null : (
        <div className={styles.keys}>
          <span className={styles.keyPair}>
            <kbd className={styles.kbd}>←</kbd>
            <kbd className={styles.kbd}>→</kbd>
          </span>
          <span>Move along the shelf</span>
          <kbd className={styles.kbd}>Enter</kbd>
          <span>Pick up a volume</span>
          <kbd className={styles.kbd}>Esc</kbd>
          <span>Put it back</span>
        </div>
      )}
    </header>
  );
}

/** The skeleton spines of B12: the shelf's widths (phone widths after them), stepping down in height. */
const SKELETON: { w: number; h: number; wp: number; hp: number }[] = [
  { w: 72, h: 270, wp: 50, hp: 226 },
  { w: 94, h: 256, wp: 60, hp: 212 },
  { w: 119, h: 242, wp: 72, hp: 198 },
  { w: 80, h: 270, wp: 56, hp: 226 },
  { w: 90, h: 256, wp: 72, hp: 212 },
  { w: 91, h: 242, wp: 0, hp: 0 },
];

/** The shelf while it loads (B3ShelfLoading): flat blocks with a sheen on the stand, no words but "Loading" for screen readers. */
export function ShelfLoading() {
  return (
    <main id="main" className={styles.main} aria-busy="true">
      <p role="status" className="sr-only">
        Loading
      </p>
      <ShelfHead volumes={0} loading />
      <div className={styles.standCol}>
        <StandFrame>
          <ShelfLabel number="··" loading />
          <div className={stand.skRow} aria-hidden="true">
            {SKELETON.map((s, i) => (
              <span
                key={i}
                className={cx(stand.skSpine, s.wp === 0 && stand.skSix)}
                style={{ "--w": `${s.w}px`, "--h": `${s.h}px`, "--w-phone": `${s.wp}px`, "--h-phone": `${s.hp}px` } as CSSProperties}
              >
                <Skeleton shape="block" />
              </span>
            ))}
          </div>
          <Plank />
        </StandFrame>
      </div>
    </main>
  );
}
