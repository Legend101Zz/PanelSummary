"use client";

import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, getEdition, isActive, listBooks, type LibraryBook } from "@/lib/api";
import { usePoll } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { Button, Notice, Skeleton, UploadIcon, cx } from "@/components/ui";
import { SHELF_LOAD_ERROR, VISITOR, limitsSentence, shelfIntro, shelfLabel, type LimitValues } from "@/lib/words";
import { FirstRun } from "./FirstRun";
import { OfflineGate } from "./OfflineGate";
import { usePickUp } from "./PickedVolume";
import { BareShelf, Plank, ShelfLabel, StandBooks, StandFrame, type PlateShows } from "./Stand";
import type { ShelfBook } from "./spine";
import { useServerStatus } from "./useServerStatus";
import { makeView, publicStand, shelfView, type LoadError } from "./views";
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

/** Read page 1 of a running edition's own page list, so a spine inks up with the pages drawn so far (see `load`). */
async function withLiveEditions(list: LibraryBook[]): Promise<ShelfBook[]> {
  // an edition that still runs: read its own page statuses, so the spine inks up with the pages drawn so far
  const live = await Promise.all(list.map((b) => (b.latest_edition && isActive(b.latest_edition.status) ? getEdition(b.latest_edition.id).catch(() => null) : null)));
  return list.map((b, i) => {
    const detail = live[i];
    if (!detail || !b.latest_edition) return b;
    return {
      ...b,
      latest_edition: {
        ...b.latest_edition,
        status: detail.status,
        page_total: detail.page_total || detail.pages.length,
        pages_accepted: detail.pages.filter((p) => p.status === "accepted").length,
        // four pages draw at once, so pages 2 to 4 often finish before page 1: say page 1 is ready only when it is
        page_one_ready: detail.pages.some((p) => p.page_number === 1 && p.status === "accepted"),
      },
    };
  });
}

/**
 * The shelf at /. Who is asking decides what it is (shelfView): the maker's own shelf, with no books the empty shelf (same
 * route, a page, not a redirect); a guest, or a member with no books, the one stand of public manga.
 */
export function ShelfScreen() {
  const me = useMe();
  const [books, setBooks] = useState<ShelfBook[] | null>(null);
  // the public list, for a signed-in person with no books of their own
  const [publicBooks, setPublicBooks] = useState<ShelfBook[] | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  // the public list failed (it is a second request): shown as an error with "Try again", and asked again by the poll
  const [publicError, setPublicError] = useState<LoadError | null>(null);
  const { status, refresh } = useServerStatus();
  const view = shelfView(me, books ?? []);
  // a guest has no shelf of their own: they get the public list. Nothing is asked before we know who this is.
  const scope: "mine" | "public" = me.status === "ready" && !me.user ? "public" : "mine";
  const asked = me.status !== "loading";

  const load = useCallback(async () => {
    if (!asked) return;
    try {
      setBooks(await withLiveEditions(await listBooks(scope)));
      setError(null);
    } catch (e) {
      setError({ message: SHELF_LOAD_ERROR, offline: e instanceof ApiError && e.status === 0 });
    }
  }, [asked, scope]);

  const loadPublic = useCallback(async () => {
    try {
      setPublicBooks(await withLiveEditions(await listBooks("public")));
      setPublicError(null);
    } catch (e) {
      // not an empty list: that would say "No manga to read yet." about a site that has some
      setPublicError({ message: SHELF_LOAD_ERROR, offline: e instanceof ApiError && e.status === 0 });
    }
  }, []);

  // picking a volume up: the dialog (in a portal) follows the live book from the poll; a resume that went through after
  // the volume was put back refreshes the shelf, so the spine shows it drawing again
  const shown = view === "member-empty" ? publicBooks : books;
  const { pickedId, pick, dialog } = usePickUp(shown, { onResumed: load, onVisibility: load });

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (view === "member-empty" && publicBooks === null && !publicError) loadPublic();
  }, [view, publicBooks, publicError, loadPublic]);
  useEffect(() => {
    if (books && scope === "mine") writeHadBooks(books.length > 0);
  }, [books, scope]);

  const busy = !!shown?.some((b) => b.status === "uploaded" || b.status === "parsing" || isActive(b.latest_edition?.status));
  // keep polling while the server cannot be reached: the band goes by itself when the next request works
  usePoll(
    () => {
      if (me.status === "offline") void me.refresh();
      if (view === "member-empty" && publicError) void loadPublic();
      return load();
    },
    4000,
    busy || !!error?.offline || !!publicError || me.status === "offline",
  );

  // the server cannot be reached and this browser never saw a book on the shelf: show the empty shelf with the offline band
  const unreachableFirstRun = books === null && !!error?.offline && !readHadBooks();
  // the orange "Make your own manga" is the maker's only: an unreachable server shows it to nobody (we do not know who this is)
  const canMake = makeView(me) === "maker";
  if (view === "maker" && books && books.length === 0) return <FirstRun status={status} onRefresh={refresh} canMake={canMake} />;
  if (unreachableFirstRun) return <FirstRun status={null} onRefresh={() => { refresh(); load(); }} canMake={canMake} />;
  // every state below is drawn through the one ShelfFrame: its main, columns and stand stay the same elements from the loading
  // shelf to the books, so the lamp on the stand is one element all along (it keeps focus, and a switch under way goes on)
  let frame: ShelfFrameProps;
  const unknown = me.status === "offline" && !error;
  const askAgain = () => {
    if (me.status === "offline") void me.refresh();
    void load();
  };
  if (unknown) {
    // nobody can say who this is (GET /auth/me failed): the line and Try again over a bare stand. The books may have come, but whose they are is not known
    frame = makerFrame({ books: null, error: { message: SHELF_LOAD_ERROR, offline: true }, canAdd: false, onRetry: askAgain, onPick: pick, title: shelfLabel(false) });
  } else if (view === "guest" || view === "member-empty") {
    const stand = publicStand(view, books, publicBooks, error, publicError);
    const retry = () => {
      void load();
      if (view === "member-empty") void loadPublic();
    };
    frame = stand.loading
      ? loadingFrame()
      : publicFrame({ books: stand.list, error: stand.error, signedIn: view === "member-empty", onRetry: retry, onPick: pick, pickedId });
  } else if ((books === null && !error) || (view === "loading" && !error)) {
    frame = loadingFrame();
  } else {
    frame = makerFrame({ books, error, limits: status?.limits, canAdd: view === "maker", onRetry: askAgain, onPick: pick, pickedId });
  }

  return (
    <>
      <ShelfFrame {...frame} />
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
      <div className={cx(styles.cols, publicCols && styles.publicCols)}>
        {head}
        {/* the stand is always there: a shelf that could not load shows it bare, so the books arrive onto it and nothing else moves */}
        <div className={styles.standCol}>
          <StandFrame plate={plate}>{shelf}</StandFrame>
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
  /** The name on the bare stand (no books): "Made by you" unless given. */
  title?: string;
}

/** The full shelf, or the failed load: the offline band or the error above the title column and the stand. */
export function ShelfView(props: ShelfViewProps) {
  return <ShelfFrame {...makerFrame(props)} />;
}

function makerFrame({ books, error, limits, onRetry, onPick, pickedId = null, canAdd = true, title }: ShelfViewProps): ShelfFrameProps {
  return {
    error,
    onRetry,
    head: <ShelfHead volumes={books ? books.length : null} limits={limits} canAdd={canAdd} />,
    shelf: books ? <StandBooks books={books} onPick={onPick} outId={pickedId} addSlot={canAdd} /> : <BareShelf title={title} />,
    hint: !!books,
  };
}

export interface PublicShelfProps {
  /** The public manga; null when they could not be loaded (an error is set then). */
  books: ShelfBook[] | null;
  error: { message: string; offline: boolean } | null;
  /** A signed-in person with no books of their own: the page is their shelf, and says that making opens soon. */
  signedIn: boolean;
  onRetry: () => void;
  onPick: (book: ShelfBook, spineEl: HTMLElement) => void;
  pickedId?: string | null;
}

/**
 * The shelf of a person who cannot make manga: one stand titled "Public manga" (the h1; the plate shows only on a wide screen),
 * whose volumes open to Read and Book page. A member's page has the same heading as a guest's.
 * No Add a book, no limits, no keys to make. A signed-in member is told that making their own manga opens soon.
 */
export function PublicShelf(props: PublicShelfProps) {
  return <ShelfFrame {...publicFrame(props)} />;
}

function publicFrame({ books, error, signedIn, onRetry, onPick, pickedId = null }: PublicShelfProps): ShelfFrameProps {
  return {
    error,
    onRetry,
    publicCols: true,
    head: <PublicHead books={books} signedIn={signedIn} />,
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

/** The public shelf's title column: "Public manga", the member's line that making opens soon, and the keys when there are books. */
function PublicHead({ books, signedIn }: { books: ShelfBook[] | null; signedIn: boolean }) {
  return (
    <header className={cx(styles.head, styles.publicHead)}>
      <h1 className={cx(styles.h1, styles.publicH1)}>{VISITOR.publicTitle}</h1>
      {signedIn ? <p className={styles.soonLine}>{VISITOR.soon}</p> : null}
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
 * volumes is null when the shelf could not be loaded: then only the title and the limits show (no count, no keys).
 */
function ShelfHead({ volumes, limits, loading = false, canAdd = true }: { volumes: number | null; limits?: LimitValues; loading?: boolean; canAdd?: boolean }) {
  const known = !loading && volumes !== null;
  return (
    <header className={styles.head}>
      {loading ? (
        // no heading words before /auth/me has answered ("My shelf" is the maker's): the heading's line is held, hidden from assistive technology
        <span aria-hidden="true" className={styles.h1} data-reserve="title">
          {"\u00a0"}
        </span>
      ) : (
        <h1 className={styles.h1}>{shelfLabel(canAdd)}</h1>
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
          {known ? <p className={styles.intro}>{shelfIntro(volumes)}</p> : volumes === null ? <span aria-hidden="true" className={styles.introRoom} /> : null}
          <p className={styles.limitsLine}>{limitsSentence(limits)}</p>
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
      {!known ? null : (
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

/** The skeleton spines of B12: the shelf's widths (phone widths after them), stepping down in height. */
const SKELETON: { w: number; h: number; wp: number; hp: number }[] = [
  { w: 72, h: 270, wp: 50, hp: 226 },
  { w: 94, h: 256, wp: 60, hp: 212 },
  { w: 119, h: 242, wp: 72, hp: 198 },
  { w: 80, h: 270, wp: 56, hp: 226 },
  { w: 90, h: 256, wp: 72, hp: 212 },
  { w: 91, h: 242, wp: 0, hp: 0 },
];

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
        <ShelfLabel loading />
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
      </>
    ),
  };
}
