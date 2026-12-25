"use client";

import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useRef } from "react";
import { usePoll } from "@/lib/hooks";
import { isMember, makingKnown, useMe } from "@/lib/me";
import { rememberLast } from "@/lib/view";
import { Button, Notice, Skeleton, UploadIcon, cx } from "@/components/ui";
import { SHELF_LOAD_ERROR, VISITOR, limitsSentence, makeLater, shelfIntro, shelfLabel, type LimitValues } from "@/lib/words";
import { FirstRun } from "./FirstRun";
import { OfflineGate } from "./OfflineGate";
import { usePickUp } from "./PickedVolume";
import { SavedRow } from "./SavedRow";
import { BareShelf, Plank, ShelfLabel, StandBooks, StandFrame, type PlateShows } from "./Stand";
import { isBusy, useList } from "./lists";
import type { ShelfBook } from "./spine";
import { useServerStatus } from "./useServerStatus";
import { makeView, shelfView } from "./views";
import stand from "./stand.module.css";
import styles from "./shelf.module.css";

const HAD_BOOKS_KEY = "ps.shelf-had-books";
/** Per-viewer convenience only: did this browser ever see books on the person's own shelf, made or saved? Without it, an unreachable server shows the first run. */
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

/**
 * The shelf at /shelf. Who is asking decides what it is (shelfView): a signed-in person's own, what they made on the first row and what they saved
 * on the second (with nothing made yet, the empty shelf: same route, a page, not a redirect; for somebody who cannot make manga the second row
 * alone); a guest, the one stand of public manga.
 */
export function ShelfScreen() {
  const me = useMe();
  const { status, refresh } = useServerStatus();
  const view = shelfView(me);
  const signedIn = me.status === "ready" ? me.user : null;
  // a guest has no shelf of their own: they get the public list. Nothing is asked before we know who this is.
  const scope: "mine" | "public" = me.status === "ready" && !me.user ? "public" : "mine";
  // Signed out in another tab: both rows can find it out at the same moment. One question, and both wait for its answer: of two that overlap only
  // the newer one's counts, so the row whose question ends first would say that it failed.
  const asking = useRef<Promise<void> | null>(null);
  const { refresh: askWho } = me;
  const signedOut = useCallback(() => (asking.current ??= askWho().finally(() => (asking.current = null))), [askWho]);
  // an id, or how it stands with somebody who has none here: "ready" is a guest, "offline" is nobody knows who
  const { books, error, load } = useList(scope, me.status === "loading" ? null : (me.user?.id ?? me.status), isMember(me), signedIn ? signedOut : undefined);
  const saved = useList("saved", signedIn?.id ?? null, false, signedOut);

  // picking a volume up, from either row (nobody can save their own, so none stands on both): the dialog (in a portal) follows
  // the live book from the poll; a resume that went through after the volume was put back refreshes the shelf, so the spine
  // shows it drawing again
  const onShelf = books || saved.books ? [...(books ?? []), ...(saved.books ?? [])] : null;
  const { pickedId, pick, dialog, said } = usePickUp(onShelf, { onResumed: load, onVisibility: load, onUnsaved: saved.drop });

  // on their own shelf, made or saved; none is known only when both rows have answered
  const had = !signedIn ? null : books?.length || saved.books?.length ? true : books && saved.books ? false : null;
  useEffect(() => {
    if (had !== null) writeHadBooks(had);
  }, [had]);

  const askSaved = isBusy(saved.books) || !!saved.error;
  // keep polling while the server cannot be reached: the band goes by itself when the next request works
  usePoll(
    () => {
      if (me.status === "offline") void me.refresh();
      return Promise.all([load(), askSaved ? saved.load() : null]);
    },
    4000,
    isBusy(books) || askSaved || !!error?.offline || me.status === "offline",
  );

  const askAgain = () => {
    if (me.status === "offline") void me.refresh();
    void load();
    if (saved.error) void saved.load();
  };
  // a member who made nothing has only the second row
  const alone = view === "member" && books?.length === 0;
  // what stands here sizes the loading view of the next visit; undefined while that is not known
  const shape = !books || view === "loading" ? undefined : alone ? "saved" : view === "maker" && books.length === 0 ? "first" : null;
  useEffect(() => {
    if (shape !== undefined) rememberLast("shelf", shape);
  }, [shape]);
  // the words of the first row's failure, over the page, are for both
  const savedRow = signedIn ? <SavedRow books={saved.books} failed={!!saved.error && !(error && !books)} onRetry={saved.load} onPick={pick} outId={pickedId} number={alone ? "01" : undefined} /> : null;
  const told = (
    <p role="status" className="sr-only">
      {said}
    </p>
  );

  // the server cannot be reached and this browser never saw a book on the shelf: show the empty shelf with the offline band
  const unreachableFirstRun = books === null && !!error?.offline && !readHadBooks();
  // the orange "Make your own manga" is the maker's only: an unreachable server shows it to nobody (we do not know who this is)
  const canMake = makeView(me) === "maker";
  if ((view === "maker" && books?.length === 0) || unreachableFirstRun) {
    return (
      <>
        <FirstRun status={unreachableFirstRun ? null : status} onRefresh={unreachableFirstRun ? () => { refresh(); askAgain(); } : refresh} canMake={canMake} saved={savedRow} />
        {told}
        {dialog}
      </>
    );
  }
  // every state below is drawn through the one ShelfFrame: its main, columns and stand stay the same elements from the loading
  // shelf to the books, so the lamp on the stand is one element all along (it keeps focus, and a switch under way goes on)
  let frame: ShelfFrameProps;
  const unknown = me.status === "offline" && !error;
  if (unknown) {
    // nobody can say who this is (GET /auth/me failed): the line and Try again over a bare stand. The books may have come, but whose they are is not known
    frame = makerFrame({ books: null, error: { message: SHELF_LOAD_ERROR, offline: true }, canAdd: false, onRetry: askAgain, onPick: pick, title: shelfLabel(false) });
  } else if (!error && (books === null || view === "loading")) {
    frame = loadingFrame();
  } else if (view === "guest") {
    frame = publicFrame({ books, error, onRetry: askAgain, onPick: pick, pickedId });
  } else {
    frame = makerFrame({ books, error, limits: status?.limits, canAdd: view === "maker", own: view !== "loading", onRetry: askAgain, onPick: pick, pickedId, saved: savedRow, savedCount: saved.books?.length });
  }

  return (
    <>
      <ShelfFrame {...frame} />
      {told}
      {frame.busy || unknown ? null : dialog}
    </>
  );
}

/**
 * What one state of the shelf puts in the frame. The frame's own elements (main, the columns, the stand column and the stand
 * with its lamp) are the same in every state; only these parts change.
 */
export interface ShelfFrameProps {
  /** The loading shelf: main is aria-busy, and says only "Loading your shelf" to screen readers. */
  busy?: boolean;
  /** The bands over the columns: the offline band, or the error with Try again. */
  error?: { message: string; offline: boolean } | null;
  onRetry?: () => void;
  /** The public shelf's columns (its title over or beside the one stand of public manga). */
  publicCols?: boolean;
  /** The title column. */
  head: ReactNode;
  plate?: PlateShows;
  /** What stands on the stand: the skeleton, the books, the bare shelf or the empty row. */
  shelf: ReactNode;
  /** The line under the stand that says a volume can be picked up. */
  hint?: boolean;
}

/** The one frame of every state of the shelf (see ShelfFrameProps): each state fills its slots, and the lamp stays. */
export function ShelfFrame({ busy = false, error = null, onRetry, publicCols = false, head, plate = "always", shelf, hint = false }: ShelfFrameProps) {
  const retry = onRetry ?? (() => undefined);
  return (
    <main id="main" className={styles.main} aria-busy={busy ? "true" : undefined}>
      {busy ? (
        <p role="status" className="sr-only">
          Loading your shelf
        </p>
      ) : null}
      {error?.offline ? (
        <div className={styles.full}>
          <OfflineGate onRetry={retry} />
        </div>
      ) : null}
      {error && !error.offline ? (
        <div className={cx(styles.full, styles.block)}>
          <Notice tone="needs" role="alert" title={error.message} />
          <Button variant="secondary" size="sm" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : null}
      {/* the loading view's room for the words over a shelf with nothing made yet (FirstRun), and over the public one where its title column has
          the top line: it stands in for the title column */}
      {busy ? <div className={styles.skFirst} aria-hidden="true" data-reserve="first-run" /> : null}
      <div className={cx(styles.cols, publicCols && styles.publicCols)}>
        {head}
        {/* the same for the public shelf's title column beside the stand */}
        {busy ? <div className={styles.skGuest} aria-hidden="true" data-reserve="public" /> : null}
        {/* the stand is always there: a shelf that could not load shows it bare, so the books arrive onto it and nothing else moves */}
        <div className={styles.standCol}>
          <StandFrame plate={plate} loading={busy}>{shelf}</StandFrame>
          {hint ? <p className={styles.tapHint}>Tap a volume to pick it up.</p> : null}
        </div>
      </div>
    </main>
  );
}

export interface ShelfViewProps {
  /** null when the shelf could not be loaded yet (an error is set then) */
  books: ShelfBook[] | null;
  error: { message: string; offline: boolean } | null;
  limits?: LimitValues;
  onRetry: () => void;
  onPick: (book: ShelfBook, spineEl: HTMLElement) => void;
  /** The volume that is picked up: its slot on the shelf stays empty. */
  pickedId?: string | null;
  /** The person can make manga: the shelf has the Add a book button and slot. Only then. */
  canAdd?: boolean;
  /** These are the person's own books, so the page is "My shelf", also for a member who cannot make manga right now. As `canAdd` unless given. */
  own?: boolean;
  /** The name on the bare stand (no books): "Made by you" unless given. */
  title?: string;
  /** The second row. With no books of their own and no way to make any, it is the only one. */
  saved?: ReactNode;
  /** How many volumes stand on the second row, when that is known. */
  savedCount?: number;
}

/** The full shelf, or the failed load: the offline band or the error above the title column and the stand. */
export function ShelfView(props: ShelfViewProps) {
  return <ShelfFrame {...makerFrame(props)} />;
}

function makerFrame({ books, error, limits, onRetry, onPick, pickedId = null, canAdd = true, own = canAdd, title, saved, savedCount = 0 }: ShelfViewProps): ShelfFrameProps {
  const alone = !!saved && !canAdd && books?.length === 0;
  return {
    error,
    onRetry,
    head: <ShelfHead volumes={books ? books.length : null} saved={savedCount} limits={limits} canAdd={canAdd} own={own} />,
    plate: alone ? "saved" : "always",
    shelf: (
      <>
        {alone ? null : books ? <StandBooks books={books} onPick={onPick} outId={pickedId} addSlot={canAdd} /> : <BareShelf title={title} />}
        {saved}
      </>
    ),
    hint: (books?.length ?? 0) + savedCount > 0,
  };
}

export interface PublicShelfProps {
  /** The public manga; null when they could not be loaded (an error is set then). */
  books: ShelfBook[] | null;
  error: { message: string; offline: boolean } | null;
  onRetry: () => void;
  onPick: (book: ShelfBook, spineEl: HTMLElement) => void;
  pickedId?: string | null;
}

/**
 * A guest's shelf: one stand titled "Public manga" (the h1; the plate shows only on a wide screen), whose volumes open to Read
 * and Book page. No Add a book, no limits, no keys to make.
 */
export function PublicShelf(props: PublicShelfProps) {
  return <ShelfFrame {...publicFrame(props)} />;
}

function publicFrame({ books, error, onRetry, onPick, pickedId = null }: PublicShelfProps): ShelfFrameProps {
  return {
    error,
    onRetry,
    publicCols: true,
    head: <PublicHead books={books} />,
    plate: "wide",
    shelf: !books ? (
      <BareShelf title={VISITOR.publicTitle} />
    ) : books.length > 0 ? (
      <StandBooks books={books} onPick={onPick} outId={pickedId} title={VISITOR.publicTitle} addSlot={false} />
    ) : (
      <section aria-labelledby="shelf-public" className={stand.section}>
        <ShelfLabel id="shelf-public" title={VISITOR.publicTitle} />
        <div className={stand.emptyRow}>
          <div className={stand.emptyText}>
            <p className={styles.emptyHeading}>{VISITOR.noManga}</p>
          </div>
        </div>
        <Plank />
      </section>
    ),
    hint: !!books && books.length > 0,
  };
}

/** The public shelf's title column: "Public manga", and the keys when there are books. */
function PublicHead({ books }: { books: ShelfBook[] | null }) {
  return (
    <header className={cx(styles.head, styles.publicHead)}>
      <h1 className={cx(styles.h1, styles.publicH1)}>{VISITOR.publicTitle}</h1>
      {books && books.length > 0 ? (
        <div className={styles.keys}>
          <span className={styles.keyPair}>
            <kbd className={styles.kbd}>←</kbd>
            <kbd className={styles.kbd}>→</kbd>
            <kbd className={styles.kbd}>↑</kbd>
            <kbd className={styles.kbd}>↓</kbd>
          </span>
          <span>Move along the shelf</span>
          <kbd className={styles.kbd}>Enter</kbd>
          <span>Pick up a volume</span>
          <kbd className={styles.kbd}>Esc</kbd>
          <span>Put it back</span>
        </div>
      ) : !books ? (
        // the keys' room, with nothing in it: where the title column sits above the stand (1281 to 1363 px) the stand must not move when they arrive
        <span aria-hidden="true" className={styles.keysRoom} />
      ) : null}
    </header>
  );
}

/**
 * The title column: "My shelf", the line, the limits, a plain "Add a book" (nothing on the full shelf is orange) and the keys.
 * On a wide desktop it stands right of the stand (B1); from 821 to 1280 px it is a short header above the stand; on a phone
 * it is the 64 px header with the title and Add a book (B3ShelfPhone). It comes first in the page, so the h1 is read first.
 * volumes is null when the shelf could not be loaded: then only the title and the limits show (no count, no keys). A member who cannot
 * make manga reads that (makeLater) where the limits of a PDF would be.
 */
function ShelfHead({ volumes, saved = 0, limits, loading = false, canAdd = true, own = canAdd }: { volumes: number | null; saved?: number; limits?: LimitValues; loading?: boolean; canAdd?: boolean; own?: boolean }) {
  const making = makingKnown(useMe());
  const known = !loading && volumes !== null;
  const intro = known ? shelfIntro(volumes, saved) : "";
  return (
    <header className={cx(styles.head, loading && styles.skHead)} aria-hidden={loading || undefined}>
      {loading ? (
        // no heading words before /auth/me has answered ("My shelf" is the maker's): the heading's line is held, hidden from assistive technology
        <span aria-hidden="true" className={styles.h1} data-reserve="title">
          {"\u00a0"}
        </span>
      ) : (
        <h1 className={styles.h1}>{shelfLabel(own)}</h1>
      )}
      {loading ? (
        <>
          <div aria-hidden="true" className={styles.introSk}>
            <Skeleton shape="block" width="90%" height={18} />
            <Skeleton shape="block" width="70%" height={18} />
          </div>
          <Skeleton shape="block" width="100%" className={styles.limitsSk} />
        </>
      ) : (
        <>
          {intro ? <p className={styles.intro}>{intro}</p> : <span aria-hidden="true" className={styles.introRoom} />}
          <p className={styles.limitsLine}>{own && !canAdd ? makeLater(making).title : limitsSentence(limits)}</p>
        </>
      )}
      {loading || volumes === null ? (
        // the room of the maker's button, with nothing in it: no link, no word. The stylesheet shows it for the remembered maker view only.
        // A shelf that could not load holds it too, so the page does not rearrange when Try again works.
        <span aria-hidden="true" className={styles.addRoom} data-reserve="add" />
      ) : known && canAdd ? (
        <Button href="/upload" variant="secondary" size="lg" iconStart={<UploadIcon size={20} />} className={styles.addButton}>
          Add a book
        </Button>
      ) : null}
      {!intro ? null : (
        <div className={styles.keys}>
          <span className={styles.keyPair}>
            <kbd className={styles.kbd}>←</kbd>
            <kbd className={styles.kbd}>→</kbd>
            <kbd className={styles.kbd}>↑</kbd>
            <kbd className={styles.kbd}>↓</kbd>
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

/** The skeleton spines of B12, the first shelf's six and the second's three: the shelf's widths (phone widths after them), stepping down in height. */
const SKELETON: { w: number; h: number; wp: number; hp: number }[] = [
  { w: 72, h: 270, wp: 50, hp: 226 },
  { w: 94, h: 256, wp: 60, hp: 212 },
  { w: 119, h: 242, wp: 72, hp: 198 },
  { w: 80, h: 270, wp: 56, hp: 226 },
  { w: 90, h: 256, wp: 72, hp: 212 },
  { w: 91, h: 242, wp: 0, hp: 0 },
];
const SKELETON_SAVED = [
  { w: 72, h: 270, wp: 74, hp: 226 },
  { w: 72, h: 256, wp: 74, hp: 212 },
  { w: 119, h: 242, wp: 88, hp: 198 },
];

/** One shelf of the skeleton: its blank plate, flat blocks and its plank. */
function SkeletonShelf({ spines, second = false }: { spines: typeof SKELETON; second?: boolean }) {
  return (
    <>
      <ShelfLabel loading />
      <div className={cx(stand.skRow, second ? stand.skRowTwo : stand.skRowOne)} aria-hidden="true">
        {spines.map((s, i) => (
          <span
            key={i}
            className={cx(stand.skSpine, s.wp === 0 && stand.skSix, (second || i > 0) && stand.skMore)}
            aria-hidden="true"
            style={{ "--w": `${s.w}px`, "--h": `${s.h}px`, "--w-phone": `${s.wp}px`, "--h-phone": `${s.hp}px` } as CSSProperties}
          >
            <Skeleton shape="block" />
          </span>
        ))}
      </div>
      <Plank />
    </>
  );
}

/**
 * The shelf while it loads (B3ShelfLoading): flat blocks with a sheen on the stand, no words but "Loading" for screen readers.
 * The lamp on its stand is not part of the skeleton: it is the theme switch for anyone, and the same element once the shelf has loaded.
 */
export function ShelfLoading() {
  return <ShelfFrame {...loadingFrame()} />;
}

function loadingFrame(): ShelfFrameProps {
  return {
    busy: true,
    head: <ShelfHead volumes={0} loading />,
    shelf: (
      <>
        <SkeletonShelf spines={SKELETON} />
        {/* the saved row's room: only this browser's last visit says that somebody with a shelf of their own looks */}
        <div className={stand.skSecond} aria-hidden="true">
          <SkeletonShelf spines={SKELETON_SAVED} second />
        </div>
      </>
    ),
  };
}
