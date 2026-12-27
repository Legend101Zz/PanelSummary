"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  editionShown,
  getBook,
  getEdition,
  isActive,
  isDrawn,
  isPartOf,
  listEditions,
  loadPage,
  resumeEdition,
  withLink,
  type BookDetail,
  type EditionDetail,
  type EditionPage,
} from "@/lib/api";
import { fetchAhead } from "@/lib/fetchAhead";
import { FEATURES } from "@/lib/features";
import { useMedia, useNow, usePoll, useReducedMotion } from "@/lib/hooks";
import { dropSave, leftSave } from "@/lib/pendingSave";
import { isReachedPage, readPosition, readPreference, savePosition, savePreference } from "@/lib/position";
import { READER_MODE_PREF, resolveReaderMode } from "@/lib/prefs";
import { pageAsked, sharedHref } from "@/lib/shareAddress";
import { useOperatorHints } from "@/lib/operator";
import { FEED, NOT_HERE, OWN_KEY, PAID_AGAIN, freeRetryNote, freeStoppedNote, memberReason, notFoundLine, plainReason, plural, providerStopLines, queueLine, readerEnd, shelfButton, stageLine, voiceLabel, type ReaderEndKind } from "@/lib/words";
import { isSiteOwner, mayUseOwnKey, useMe, useSignedIn } from "@/lib/me";
import { freeStop, freeStopRest, freeStopTitle, stopSaysWhy, useTakesFocus, wordsOf, type FreeView } from "@/components/book/FreePages";
import { FREE_ASK_MS, freeRefusal, goOnBlock, isFreeMember, mayEnd, refusalAfter, type FreeRefusal } from "@/components/book/freeLogic";
import { ONLY_OURS, goOnAnswer, waysOn, whoPays, type Ways } from "@/components/book/goOn";
import { KEY_SETTINGS, ownStop } from "@/components/book/OwnKeyRun";
import { inLine } from "@/components/book/pageState";
import { PAIR, useRelay } from "@/components/relay/relay";
import { sendWith } from "@/components/relay/sendWith";
import { useFree } from "@/components/book/useFree";
import {
  RUN_LOAD_MS,
  RUN_LOOK_MS,
  START_NOTE_ID,
  afterEdition,
  afterLoad,
  afterLook,
  beforeFor,
  discountEarlyLook,
  holdsPaidButtons,
  loadOnce,
  lookOnce,
  runFound,
  type FlowDeps,
  type StartCheck,
} from "@/components/book/startCheck";
import { CardMenu } from "@/components/feed/CardMenu";
import { SaveButton } from "@/components/feed/SaveButton";
import { ShareButton, canShare } from "@/components/share/ShareButton";
import { partToShare } from "@/components/share/partToShare";
import type { ShareSubject } from "@/components/share/ShareMenu";
import { feedHref, nextMangaHref } from "@/components/feed/feedLogic";
import { useSaves } from "@/components/feed/useSaves";
import { SvgPage } from "@/components/SvgPage";
import { Sheet } from "@/components/Paper";
import { PageIcon, ZoomReset } from "@/components/Icons";
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  GridIcon,
  PageIcon as PageGlyph,
  PanelsIcon as PanelsGlyph,
  SourcesIcon,
} from "@/components/ui";
import { PAGE, chipBesidePage, maxZoom, overflows, panelCam, restScale, scrollStep, toPage, useCameraRig, zoomCam, type PageView, type Size } from "./camera";
import { canSave, canShowFin } from "./fin";
import { retryView, runRetry, type RetryKind } from "./retryCheck";
import { Fin } from "./FinView";
import { PagePicker } from "./PagePicker";
import { ReaderPaidButton } from "./ReaderPaidButton";
import { SharedStrip } from "./SharedStrip";
import { CHIP_BTN_W, groupPages, pageLabel, stripFits, ticksAreButtons } from "./picker";
import { SourceDrawer } from "./SourceDrawer";
import { transcript } from "./transcript";
import { useStageGestures } from "./gestures";
import styles from "./reader.module.css";

type Mode = "page" | "panel";
type Zoom = { z: number; cx: number; cy: number };
/** Zoom 1 is the resting view; cy 0 asks for the top of the page, which centres a page that fits. */
const REST: Zoom = { z: 1, cx: PAGE.w / 2, cy: 0 };
/** Width the picker button takes in the bottom bar, with its gap. */
const PICKER_BTN_W = 140;

interface Pos {
  page: number;
  /** Panel index in reading order; -1 = the last panel (entering a page backwards). */
  panel: number;
}

/** The reader on a page that somebody shared (/m/..., /s/...), and what the web server, which asks as a stranger, could say about it. */
export interface SharedView {
  /** The page that the address asks for. */
  page: number;
  /** The secret link that opened it. */
  link?: string;
  /** The part of the manga (an edition) that the address names, or null. Whether it is one of this manga, the reader asks. */
  part?: string | null;
  /** null: a stranger may not see it, or nobody could say. */
  book: { title: string; maker: string | null } | null;
  /** This browser has a session: it can be the one who made the manga. */
  signedIn: boolean;
}

/** A way out of the reader. */
interface Way {
  href: string;
  says: string;
}

const PLAIN = { getBook, listEditions, getEdition, loadPage };
/** So long nothing is shown on a shared page to a person who may be the maker, while the book does not say whose it is. */
const WHOSE_MS = 1500;
/** So long the choice of the edition waits for the book, which names the one in the feed, once the list is there. Shorter, so that the page is there when the empty screen ends. */
const IN_FEED_MS = 1000;
/** After so long an answer about a secret link that got lost is asked for once more. */
const AGAIN_MS = 1000;
/** The browser shows an address again that it had already: a reload, or Back. */
const openedAgain = () => /^(reload|back)/.test((performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type ?? "");
/** In the place that is held for Share before the manga is known. */
const NOBODYS: ShareSubject = { id: "", title: "", author: "", owner_handle: "", visibility: "private", mine: false };
export const isGone = (e: unknown) => e instanceof ApiError && e.status === 404;

export function Reader({ bookId, shared }: { bookId: string; shared?: SharedView }) {
  const params = useSearchParams();
  const debug = params.get("debug") === "1";
  const urlPage = shared ? shared.page : Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  const link = shared?.link;
  const part = shared?.part;
  const read = useMemo(() => (link ? withLink(link) : PLAIN), [link]);

  const [editionId, setEditionId] = useState<string | null>(shared ? null : params.get("edition"));
  const [edition, setEdition] = useState<EditionDetail | null>(null);
  // the book as this reader may see it: its title, who made it and whether the source PDF is theirs to open
  const [book, setBook] = useState<BookDetail | null>(null);
  const bookTitle = book?.title ?? shared?.book?.title ?? "";
  // On a shared page nothing is shown before it is known whose book it is. Without an answer the reader goes on all the same, and what comes late (the
  // strip, the menu) waits for the next page or the end, so that nothing moves.
  const unsure = !!shared && !book && (shared.signedIn || !shared.book);
  const [late, setLate] = useState(false);
  const hints = useOperatorHints();
  const [fatal, setFatal] = useState<ReaderEndKind | null>(null);
  const [pos, setPos] = useState<Pos>({ page: urlPage, panel: 0 });
  const [loaded, setLoaded] = useState<{ n: number; page: EditionPage | null; missing?: boolean; error?: string } | null>(null);
  const [mode, setMode] = useState<Mode>("page");
  const [view, setView] = useState<PageView>("read");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [midW, setMidW] = useState(0);
  const [zoom, setZoomState] = useState<Zoom>(REST);
  // gestures fire faster than React renders: the latest zoom lives in a ref too
  const zoomRef = useRef<Zoom>(REST);
  const setZoom = useCallback((z: Zoom) => {
    zoomRef.current = z;
    setZoomState(z);
  }, []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [stage, setStage] = useState<Size | null>(null);
  // Retry failed pages / Resume drawing: a paid request. `retrying`: the request is out. `retryCheck`: it got no clear answer (or the run could not be
  // loaded), so the reader finds out. `retryRefusal`: the server's own sentence, for a refused press only. See retryCheck.ts.
  const [retrying, setRetrying] = useState(false);
  const [retryCheck, setRetryCheck] = useState<StartCheck | null>(null);
  const [retryRefusal, setRetryRefusal] = useState<string | null>(null);
  // a member's press that the free pages refused, with its code: its reason stands where the button was (freeLogic.ts, as on the book page)
  const [freeRefused, setFreeRefused] = useState<FreeRefusal | null>(null);
  // the refusal on the sheet is the answer to a press on this very page: it is read out and takes the focus once, not again on every page after it
  const [answered, setAnswered] = useState(false);
  useEffect(() => setAnswered(false), [pos.page]);
  // the end of a finished manga, shown over the last page; the address bar does not change
  const [finOpen, setFinOpen] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const drawerHeadingRef = useRef<HTMLHeadingElement>(null);
  const sourceButtonRef = useRef<HTMLButtonElement>(null);
  const pickerButtonRef = useRef<HTMLButtonElement>(null);
  const midRef = useRef<HTMLDivElement>(null);
  const animateNext = useRef(false);
  const rig = useCameraRig();
  const reduced = useReducedMotion();
  const wide = useMedia("(min-width: 1024px)", true);
  const signedIn = useSignedIn(); // the dead end's way back is "my shelf" for a signed-in person

  // After a client navigation Next.js focuses the first element, the "Skip to content" link. Move that focus to the main region. A direct load is left alone, so Tab from the top still reaches the skip link.
  const mainRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let tabbed = false; // the viewer pressed Tab on this page: the skip link is theirs
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Tab") tabbed = true;
    };
    window.addEventListener("keydown", onKey, true);
    const focusMain = () => {
      if (tabbed) return;
      const a = document.activeElement;
      if (a instanceof HTMLElement && a.classList.contains("skip-link")) mainRef.current?.focus({ preventScroll: true });
    };
    const t = window.setTimeout(focusMain, 0);
    const f = window.requestAnimationFrame(() => window.requestAnimationFrame(focusMain));
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.clearTimeout(t);
      window.cancelAnimationFrame(f);
    };
  }, []);

  // ---------------------------------------------------------------- data

  const onShared = !!shared;
  const { saves, keep: keepSave, anew: savesAnew } = useSaves();
  const inFeed = useRef<Promise<string | null | undefined>>(undefined);
  useEffect(() => {
    savesAnew();
    const answer = read.getBook(bookId);
    inFeed.current = answer.then((b) => b.feed_edition_id, () => null);
    answer
      .then((b) => setBook(b))
      .catch((e) => onShared && (isGone(e) ? setFatal("missing") : setLate(true)));
  }, [bookId, read, onShared, savesAnew]);

  /** Every answer about the edition comes in here: a refusal of the free pages ends when the server no longer gives its reason. */
  const takeEdition = useCallback((next: EditionDetail) => {
    setEdition(next);
    setFreeRefused((r) => (r ? refusalAfter(r, goOnAnswer(r, next), Date.now()) : r));
  }, []);

  /** The part that the address names has just been asked for: its answer is here. */
  const partIsHere = useRef(false);
  useEffect(() => {
    if (editionId) return;
    const open = (id: string) => {
      if (link && openedAgain()) setPos({ page: readPosition(id) ?? 1, panel: 0 });
      setEditionId(id);
    };
    (async () => {
      // one that is none of this very manga, that this person may not read or that has no first page is as if none had been named
      const named = part ? await read.getEdition(part).catch((e) => (isGone(e) ? null : Promise.reject(e))) : null;
      if (part && named && isPartOf(named, bookId)) {
        partIsHere.current = true;
        takeEdition(named);
        return open(part);
      }
      const list = await read.listEditions(bookId);
      const inTheFeed = onShared && (await Promise.race([inFeed.current, new Promise<null>((r) => window.setTimeout(() => r(null), IN_FEED_MS))]));
      const found = onShared ? editionShown(list, inTheFeed || null) : list[0];
      if (found) open(found.id);
      else setFatal("empty");
    })().catch((e) => setFatal(isGone(e) ? "missing" : "load"));
  }, [bookId, read, link, part, onShared, editionId, takeEdition]);

  useEffect(() => {
    if (!unsure) return;
    const timer = window.setTimeout(() => setLate(true), WHOSE_MS);
    return () => window.clearTimeout(timer);
  }, [unsure]);
  useEffect(() => {
    if (!unsure) setLate(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos.page, finOpen]);

  // A secret link can be turned off while somebody reads. The pages around this one are here already and are drawn at once, so the server is asked beside it,
  // with each one that is turned to. An answer that is lost, also the second time, says nothing: what is here stays, and a page that is not is refused.
  useEffect(() => {
    if (!link) return;
    const { whose } = withLink(link);
    const off = (e: unknown) => isGone(e) && setFatal("missing");
    whose().catch((e) => off(e) || window.setTimeout(() => whose().catch(off), AGAIN_MS));
  }, [link, pos.page]);

  const loadEdition = useCallback(async () => {
    if (!editionId) return;
    try {
      const found = await read.getEdition(editionId);
      // an edition of another book (the address was made by hand) is not here, even if this person may read it
      if (wrongBook(found, bookId)) setFatal("missing");
      else takeEdition(found);
    } catch (e) {
      if (isGone(e)) setFatal("missing");
      else throw e;
    }
  }, [editionId, bookId, read, takeEdition]);

  useEffect(() => {
    if (partIsHere.current) partIsHere.current = false;
    else loadEdition().catch(() => setFatal("load"));
  }, [loadEdition]);

  // Gone, private or hidden by now, or only this edition is not there: the way back is the book page while there is one.
  useEffect(() => {
    if (fatal !== "missing") return;
    let live = true;
    read.getBook(bookId).then(
      (b) => live && setBook(b),
      (e) => live && isGone(e) && setBook(null),
    );
    return () => {
      live = false;
    };
  }, [fatal, bookId, read]);

  // that screen takes the place of all that was here, also of the button that had the focus
  const fatalRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (fatal) fatalRef.current?.focus({ preventScroll: true });
  }, [fatal]);

  const total = edition ? edition.page_total || edition.pages.length : 0;
  // FIN needs a finished manga with at least one drawn page; it counts the pages that were drawn (read) and those that are missing
  const drawnPages = edition ? edition.pages.filter((p) => p.status === "accepted").length : 0;
  const finReady = canShowFin(edition?.status) && drawnPages > 0;
  const summary = edition?.pages.find((p) => p.page_number === pos.page);
  const current = loaded && loaded.n === pos.page ? loaded : null;
  const page = current?.page ?? null;
  const accepted = page?.status === "accepted" && !!page.svg;

  // keep polling while anything could still change under the reader
  const waiting = !!edition && (isActive(edition.status) || (!!summary && summary.status !== "accepted" && summary.status !== "failed"));
  usePoll(loadEdition, 3000, waiting);

  // ---- a member's free pages. The site owner and a reader have none of this: `member` is false, and nothing more is asked
  const me = useMe();
  const running = isActive(edition?.status);
  const member = book?.can_make === true && isFreeMember({ ready: me.status === "ready", siteOwner: isSiteOwner(me) }, undefined, edition?.lane) === true;
  const { state: freeState, ask: askFree } = useFree(member, running);
  const now = useNow(30_000, member);
  // on whose key the manga of this page may go on: the book page's ways (goOn.ts). `go_on` speaks of the first of them
  const relay = useRelay();
  const lanes = edition?.go_on_lanes;
  const freeBlock = member && edition && !running ? goOnBlock({ kind: "again", goOn: lanes?.[0] === "own_key" ? null : edition.go_on, refused: freeRefused }) : null;
  const ways = waysOn({ lanes: running ? null : lanes, lane: edition?.lane, stop: edition?.provider_stop ?? null, goOn: edition?.go_on, key: relay.key, refused: freeRefused, oursBlocked: freeBlock !== null });
  // a reason that may have ended (the day is over, the other manga is done) is asked again, so the button comes back by itself
  usePoll(loadEdition, FREE_ASK_MS, mayEnd(freeBlock, now) || mayEnd(ways.own?.does === "wait" ? ways.own.why : null, now));
  const free: FreeView | null = member ? { state: freeState, block: freeBlock, now, said: answered && freeBlock !== null && freeRefused?.block === freeBlock, ownKey: mayUseOwnKey(me) } : null;

  // clamp an out-of-range ?page= once the page count is known
  useEffect(() => {
    if (total > 0 && pos.page > total) setPos({ page: total, panel: 0 });
  }, [total, pos.page]);

  // a shared address with a page that is not drawn opens page 1: the web server sees to it, except where it could not ask
  const opening = useRef(onShared);
  useEffect(() => {
    if (!edition || !opening.current) return;
    opening.current = false;
    if (summary?.status !== "accepted") setPos({ page: 1, panel: 0 });
  }, [edition, summary]);

  // the current page; fetched again whenever its status changes
  useEffect(() => {
    if (!editionId) return;
    let live = true;
    const n = pos.page;
    read
      .loadPage(editionId, n)
      .then((p) => live && setLoaded({ n, page: p }))
      .catch(async (e) => {
        const missing = isGone(e);
        // is it this page, or the whole manga?
        if (live && missing) await loadEdition().catch(() => undefined);
        if (!live) return;
        if (missing) setLoaded({ n, page: null, missing });
        else {
          setLoaded({ n, page: null, error: e instanceof Error ? e.message : "This page could not be loaded." });
          if (link) savePosition(editionId, n); // for the reload that this asks for: the address of a secret link names no page
        }
      });
    return () => {
      live = false;
    };
  }, [editionId, pos.page, summary?.status, read, link, loadEdition]);

  // neighbours, so turning a page is instant
  useEffect(() => {
    if (!editionId || !edition) return;
    for (const n of [pos.page + 1, pos.page - 1, pos.page + 2]) {
      const s = edition.pages.find((p) => p.page_number === n);
      if (s?.status === "accepted") read.loadPage(editionId, n).catch(() => undefined);
    }
  }, [editionId, edition, pos.page, read]);

  // the page in the address bar (never at a secret link), and the reading position for "Continue"
  const known = onShared ? !!edition : !!editionId;
  useEffect(() => {
    if (!editionId || !known || link) return;
    const url = new URL(window.location.href);
    if (onShared) url.pathname = sharedHref(bookId, pos.page);
    else {
      url.searchParams.set("edition", editionId);
      url.searchParams.set("page", String(pos.page));
    }
    // null, not history.state: Next keeps its own state only for a state that is not its own, and Back goes wrong without it
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [editionId, pos.page, bookId, onShared, known, link]);

  // The reading position for "Continue": only a page the reader really shows as the current page (loaded, drawn or marked as failed, inside the book).
  // Not the number in the address bar, not a page that is only being fetched ahead.
  const shown = loaded && loaded.n === pos.page && !loaded.missing && !loaded.error ? loaded.page?.status : null;
  useEffect(() => {
    if (editionId && isReachedPage(pos.page, total, shown)) savePosition(editionId, pos.page);
  }, [editionId, pos.page, total, shown]);

  // back/forward to an entry with another page in its address while the reader stays mounted
  useEffect(() => {
    if (link) return;
    const onPop = () => {
      const { pathname, searchParams } = new URL(window.location.href);
      const n = onShared ? pageAsked(pathname.split("/")[3]) : Math.max(1, Math.floor(Number(searchParams.get("page"))) || 1);
      setPos((p) => (p.page === n ? p : { page: n, panel: 0 }));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [onShared, link]);

  useEffect(() => {
    document.title = bookTitle ? `${bookTitle}, page ${pos.page} | PanelSummary` : "Reader | PanelSummary";
  }, [bookTitle, pos.page]);

  // ---------------------------------------------------------------- mode

  useEffect(() => {
    setMode(resolveReaderMode(readPreference(READER_MODE_PREF), window.innerWidth));
    setView(readPreference("reader-view") === "whole" ? "whole" : "read");
  }, []);

  const chooseView = (v: PageView) => {
    animateNext.current = true;
    setView(v);
    setZoom(REST);
    savePreference("reader-view", v);
  };

  const chooseMode = (m: Mode) => {
    animateNext.current = true;
    setMode(m);
    setZoom(REST);
    savePreference(READER_MODE_PREF, m);
  };

  // ---------------------------------------------------------------- camera

  const panels = useMemo(() => (page && accepted ? [...page.panels].sort((a, b) => a.order - b.order) : []), [page, accepted]);
  const panelIndex = panels.length ? (pos.panel < 0 ? panels.length - 1 : Math.min(pos.panel, panels.length - 1)) : 0;
  const activePanel = mode === "panel" && panels.length ? panels[panelIndex] : null;
  const pad = stage ? (stage.w < 600 ? 10 : 28) : 28;

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setStage((s) => (s && Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fatal]);

  /** Scale at zoom 1: the page fills the width up to a readable size, or fits whole. */
  const base = useMemo(() => (stage ? restScale(stage, pad, view) : 1), [stage, pad, view]);
  /** The page is bigger than the stage at rest, so it scrolls up and down. */
  const scrolls = !!stage && overflows(stage, restScale(stage, pad, "read")) && restScale(stage, pad, "read") > restScale(stage, pad, "whole") + 0.001;

  useLayoutEffect(() => {
    const el = midRef.current;
    if (!el) return;
    const measure = () => setMidW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [edition, chrome, fatal]);

  const targetCam = useMemo(() => {
    if (!stage) return null;
    if (activePanel) return panelCam(activePanel.bbox, stage, pad);
    return zoomCam(stage, pad, zoom.z, zoom.cx, zoom.cy, base).cam;
  }, [stage, activePanel, pad, zoom, base]);

  useLayoutEffect(() => {
    if (!targetCam) return;
    rig.setCam(targetCam, animateNext.current && !reduced);
    animateNext.current = false;
  }, [targetCam, reduced, rig, page]);

  // ---------------------------------------------------------------- navigation

  const goToPage = useCallback(
    (n: number, panel = 0) => {
      if (n < 1 || (total > 0 && n > total)) return;
      animateNext.current = false;
      setZoom(REST);
      setPos({ page: n, panel });
    },
    [total, setZoom],
  );

  const next = useCallback(() => {
    if (mode === "panel" && panels.length && panelIndex < panels.length - 1) {
      animateNext.current = true;
      setPos({ page: pos.page, panel: panelIndex + 1 });
      return;
    }
    // Next on the last stop of a finished manga opens FIN; on any other last page it does nothing, as before
    if (total > 0 && pos.page >= total && finReady) {
      setZoom(REST);
      setDrawerOpen(false);
      setChrome(true); // the bars come back with FIN: Previous is the way back on a touch screen
      setFinOpen(true);
      return;
    }
    goToPage(pos.page + 1, 0);
  }, [mode, panels.length, panelIndex, pos.page, goToPage, total, finReady, setZoom]);

  const prev = useCallback(() => {
    if (finOpen) {
      setFinOpen(false);
      return;
    }
    if (mode === "panel" && panels.length && panelIndex > 0) {
      animateNext.current = true;
      setPos({ page: pos.page, panel: panelIndex - 1 });
      return;
    }
    goToPage(pos.page - 1, mode === "panel" ? -1 : 0);
  }, [mode, panels.length, panelIndex, pos.page, goToPage, finOpen]);

  // Any move to another page or panel (a tick, the picker, Home, End) ends FIN. When FIN closes, focus goes back to the reading area.
  useEffect(() => setFinOpen(false), [pos]);
  // the manga is not finished any more (a run started again): there is no ending to show
  useEffect(() => {
    if (!finReady) setFinOpen(false);
  }, [finReady]);
  // back from a sign-in that began with Save on FIN, which the address does not name: FIN is there again, and its button does the save. Where there is
  // no button for this person (it is their own, it is not public or not there any more, it has no end now), what waited is over
  const noSave = fatal === "missing" || (!!edition && !finReady) || (!!book && !canSave(book));
  useEffect(() => {
    if (noSave) dropSave();
    else if (finReady && book && leftSave(Date.now()) === bookId) setFinOpen(true);
  }, [noSave, finReady, book, bookId]);
  const finWas = useRef(false);
  useEffect(() => {
    if (finWas.current && !finOpen) {
      const a = document.activeElement;
      if (!a || a === document.body) mainRef.current?.focus({ preventScroll: true });
    }
    finWas.current = finOpen;
  }, [finOpen]);

  const zoomed = mode === "page" && accepted && zoom.z > 1.001;
  const panable = mode === "page" && accepted && !!stage && overflows(stage, base * zoom.z);
  // The page opens at the read size and scrolls (#93 item 1, option B; docs/v0.3/U1-ui.md). The "Whole page" chip floats beside the page
  // only where the graphite beside it is wide enough. On a narrower stage it sits in the bottom bar, so it never covers the art.
  const chipBeside = !!stage && !zoomed && chipBesidePage(stage, base);
  const chipInBar = mode === "page" && accepted && scrolls && !chipBeside;
  const atTop = !!targetCam && !zoomed && targetCam.y < 1;
  const toggleView = () => chooseView(view === "whole" ? "read" : "whole");

  /** Zoom to `z` keeping the page point under stage pixel (px, py) where it is. */
  const setZoomAt = useCallback(
    (z: number, px: number, py: number, animate: boolean) => {
      if (!stage) return;
      const cur = zoomRef.current;
      const nz = Math.min(maxZoom(stage, pad, base), Math.max(1, z));
      const point = toPage(zoomCam(stage, pad, cur.z, cur.cx, cur.cy, base).cam, stage, px, py);
      const s = base * nz;
      const clamped = zoomCam(stage, pad, nz, point.x + (stage.w / 2 - px) / s, point.y + (stage.h / 2 - py) / s, base);
      animateNext.current = animate;
      setZoom({ z: nz, cx: clamped.cx, cy: clamped.cy });
    },
    [stage, pad, base, setZoom],
  );

  const resetZoom = useCallback(() => {
    animateNext.current = true;
    setZoom(REST);
  }, [setZoom]);

  const panBy = useCallback(
    (dx: number, dy: number) => {
      if (!stage) return;
      const zm = zoomRef.current;
      const s = base * zm.z;
      // start from where the camera really is: the stored centre may lie outside the clamp (zoom 1 asks for the top)
      const here = zoomCam(stage, pad, zm.z, zm.cx, zm.cy, base);
      const c = zoomCam(stage, pad, zm.z, here.cx - dx / s, here.cy - dy / s, base);
      animateNext.current = false;
      setZoom({ z: zm.z, cx: c.cx, cy: c.cy });
    },
    [stage, pad, base, setZoom],
  );

  /** Scroll the page by a part of the screen; true when it was already at that end. */
  const scrollPage = useCallback(
    (dir: 1 | -1, fraction: number) => {
      if (!stage) return true;
      const r = scrollStep(stage, pad, base, zoomRef.current, dir, fraction);
      animateNext.current = true;
      if (!r.atEdge) setZoom(r.zoom);
      return r.atEdge;
    },
    [stage, pad, base, setZoom],
  );

  useStageGestures(stageRef, {
    mode,
    zoomed,
    panable,
    // taps and swipes turn pages whatever the page state; zoom needs a drawn page
    enabled: !!current,
    onTapZone: (zone) => {
      if (zone === "left") prev();
      else if (zone === "right") next();
      else setChrome((c) => !c);
    },
    onDoubleTap: (x, y) => {
      if (!accepted) return;
      if (zoomed) resetZoom();
      else setZoomAt(2.5, x, y, true);
    },
    onSwipe: (dir) => (dir === "next" ? next() : prev()),
    onPan: panBy,
    onZoom: (factor, x, y) => {
      if (accepted) setZoomAt(zoomRef.current.z * factor, x, y, false);
    },
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      // an account dialog (sign-in, handle) is open over the reader: its keys are its own, the page behind is inert
      if (document.querySelector("[data-account-modal]")) return;
      if (pickerOpen && e.key !== "Escape") return;
      switch (e.key) {
        case "ArrowDown":
        case "ArrowUp":
          if (!panable) break;
          e.preventDefault();
          scrollPage(e.key === "ArrowDown" ? 1 : -1, 0.25);
          break;
        case " ":
          // a focused button keeps its own Space
          if (t && /^(BUTTON|A)$/.test(t.tagName)) break;
          e.preventDefault();
          if (e.shiftKey) {
            if (panable ? scrollPage(-1, 0.85) : true) prev();
          } else if (panable ? scrollPage(1, 0.85) : true) next();
          break;
        case "ArrowRight":
        case "PageDown":
          e.preventDefault();
          next();
          break;
        case "ArrowLeft":
        case "PageUp":
          e.preventDefault();
          prev();
          break;
        case "Home":
          e.preventDefault();
          goToPage(1);
          break;
        case "End":
          e.preventDefault();
          if (total) goToPage(total, mode === "panel" ? -1 : 0);
          break;
        case "+":
        case "=":
          if (mode === "page" && accepted && stage) setZoomAt(zoomRef.current.z * 1.5, stage.w / 2, stage.h / 2, true);
          break;
        case "-":
          if (mode === "page" && accepted && stage) setZoomAt(zoomRef.current.z / 1.5, stage.w / 2, stage.h / 2, true);
          break;
        case "0":
          if (mode === "page") resetZoom();
          break;
        case "Escape":
          if (pickerOpen) {
            setPickerOpen(false);
            pickerButtonRef.current?.focus();
          } else if (drawerOpen) {
            setDrawerOpen(false);
            sourceButtonRef.current?.focus();
          } else if (zoomed) resetZoom();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, goToPage, total, mode, stage, accepted, zoomed, panable, scrollPage, setZoomAt, resetZoom, drawerOpen, pickerOpen]);

  // ---------------------------------------------------------------- drawer

  const toggleDrawer = () => {
    setDrawerOpen((open) => {
      if (open) requestAnimationFrame(() => sourceButtonRef.current?.focus());
      else requestAnimationFrame(() => drawerHeadingRef.current?.focus());
      return !open;
    });
  };

  // The one place that changes the check: once it shows that a run exists, no refusal of an earlier press stays on the page.
  const checkRef = useRef<StartCheck | null>(null);
  const sendingRef = useRef(false);
  const checkCount = useRef(0);
  const lookBusy = useRef(false);
  const lastCountedLook = useRef(0);
  const epoch = useRef(0);
  const changeCheck = useCallback((next: StartCheck | null) => {
    checkRef.current = next;
    setRetryCheck(next);
    if (runFound(next)) {
      setRetryRefusal(null);
      setFreeRefused(null);
    }
  }, []);
  // The person opened another book or edition: nothing from an earlier press may reach the page.
  useEffect(() => {
    epoch.current += 1;
    sendingRef.current = false;
    setRetrying(false);
    changeCheck(null);
    setRetryRefusal(null);
    setFreeRefused(null);
    return () => {
      epoch.current += 1;
    };
  }, [bookId, editionId, changeCheck]);
  // What the engine asks and applies for one press or one check: dropped once the person left or the check is over.
  const flowFor = useCallback(
    (checkId: number | null): FlowDeps => {
      const mine = epoch.current;
      return {
        fetch: (id) => getEdition(id),
        apply: (next) => {
          if (!wrongBook(next, bookId)) takeEdition(next);
        },
        stale: () => epoch.current !== mine || (checkId !== null && checkRef.current?.id !== checkId),
      };
    },
    [bookId, takeEdition],
  );
  const lookNow = useCallback(async () => {
    const c = checkRef.current;
    if (!c || (c.phase !== "looking" && c.phase !== "none") || lookBusy.current) return;
    lookBusy.current = true;
    try {
      const looksBefore = c.phase === "looking" ? c.looks : 0;
      const startedAt = Date.now();
      const asked = await lookOnce({ before: c.before, looks: looksBefore }, { ...flowFor(c.id), list: async () => [] });
      const outcome = discountEarlyLook(asked, looksBefore, startedAt - lastCountedLook.current);
      if (outcome.kind === "again" && outcome.looks > looksBefore) lastCountedLook.current = startedAt;
      const now = checkRef.current;
      if (!now || now.id !== c.id || (now.phase !== "looking" && now.phase !== "none")) return;
      const next = afterLook(now, outcome);
      if (next !== undefined) changeCheck(next);
    } finally {
      lookBusy.current = false;
    }
  }, [flowFor, changeCheck]);
  const loadNow = useCallback(async () => {
    const c = checkRef.current;
    if (!c || c.phase !== "loading") return;
    const next = afterLoad(c, await loadOnce(c.editionId, flowFor(c.id)));
    if (next !== undefined && checkRef.current?.id === c.id) changeCheck(next);
  }, [flowFor, changeCheck]);
  // The reader asks again, at the book page's pace: for a run it accepted but could not load, and for a run it cannot see. A look that finds
  // nothing is asked once more before the page says so, then now and then.
  usePoll(loadNow, RUN_LOAD_MS, retryCheck?.phase === "loading");
  usePoll(lookNow, RUN_LOOK_MS, retryCheck?.phase === "looking" || retryCheck?.phase === "none");
  // The reader's own edition (its poll) may show the run before the check does.
  useEffect(() => {
    const next = afterEdition(retryCheck, edition);
    if (next !== undefined) changeCheck(next);
  }, [retryCheck, edition, changeCheck]);

  // One paid request per press: a second press, while one is out or while the reader finds out, sends nothing.
  const retry = async (kind: RetryKind) => {
    if (!editionId || !edition || sendingRef.current || holdsPaidButtons(checkRef.current)) return;
    sendingRef.current = true;
    setRetrying(true);
    setRetryRefusal(null);
    setFreeRefused(null);
    setAnswered(false);
    lastCountedLook.current = 0;
    const mine = epoch.current;
    const id = ++checkCount.current;
    try {
      // the code of a refusal is on the error itself; the check knows its status and its words
      let coded: FreeRefusal | null = null;
      const own = ways.first === "own";
      const who = own ? whoPays("own_key", edition.pair ?? PAIR) : lanes?.includes("own_key") || edition.lane === "own_key" ? whoPays(isSiteOwner(me) ? "owner" : "free") : undefined;
      const send = () =>
        sendWith(relay, who, () => resumeEdition(editionId, who)).catch((e: unknown) => {
          if (member || own) coded = freeRefusal(e, kind, "", Date.now(), who?.lane);
          throw e;
        });
      const done = await runRetry(kind, beforeFor(kind, edition), id, { ...flowFor(null), send });
      if (done.stale || epoch.current !== mine) return;
      // it says why this press started nothing: there is no run to look for, whether or not the read after it answered
      if (coded && (done.refusal || done.check?.phase === "looking")) {
        setFreeRefused(coded);
        setAnswered(true);
        askFree();
        return;
      }
      // first the check: one that shows the run takes the refusal of an earlier press with it, and this press's own is set after it
      if (done.check !== undefined) changeCheck(done.check);
      if (done.refusal) {
        setRetryRefusal(done.refusal);
        setAnswered(true);
      }
      // no answer: look at once, then at the reader's own pace (usePoll above)
      if (done.check?.phase === "looking") void lookNow();
    } finally {
      if (epoch.current === mine) {
        sendingRef.current = false;
        setRetrying(false);
      }
    }
  };
  const retryState = retryView(retryCheck, retrying, retryRefusal);

  // ---------------------------------------------------------------- render

  const bookHref = `/books/${bookId}`;
  const readerHref = editionId ? `/books/${bookId}/read?edition=${editionId}&page=${pos.page}` : `/books/${bookId}/read`;
  const atStart = pos.page <= 1 && (mode !== "panel" || panelIndex === 0 || !panels.length);
  const atEnd = total > 0 && pos.page >= total && (mode !== "panel" || !panels.length || panelIndex >= panels.length - 1);

  // Whoever was sent here came from no page of the book, and at a secret link there is none for them. The maker's ways are the usual ones.
  const visiting = onShared && !book?.mine;
  if (fatal) {
    const mayMake = book?.can_make === true;
    // "Back to the book" only where the book page is there for this person: the maker's, or a book that loaded
    const backToBook = mayMake || !!book || fatal === "load";
    if (visiting) return sharedEndScreen(fatal, fatalRef);
    const way = backToBook ? { href: bookHref, says: "Back to the book" } : { href: "/shelf", says: shelfButton(signedIn) };
    return readerEndScreen(readerEnd(fatal, mayMake, hints, signedIn).lines, way, fatalRef);
  }

  // Somebody else's manga: the strip that says who shared it, and the menu. A browser without a session is not the maker's, so a shared page has them at once.
  const by = book ? (book.mine || late ? null : { title: book.title, maker: book.owner_handle }) : unsure ? null : shared?.book;
  const held = unsure && !late;
  // Share: its place in the bar is held from the start, so nothing moves when it is known whether this person can share the manga. Whoever reads with a
  // secret link cannot send it on from here: only its maker gives that link, and the link is in no page's hands.
  const subject: ShareSubject | null = book ?? (shared?.book ? { id: bookId, title: shared.book.title, author: "", owner_handle: shared.book.maker, visibility: "public", mine: false } : null);
  const sharable = book ? canShare(book) : !!subject;
  // the link names the part that is open; without its first page it names another one (partToShare), of which this is no page
  const pageToShare = accepted && !finOpen && edition && isDrawn(edition.pages, 1) ? pos.page : undefined;
  const lookAgain = () => void read.getBook(bookId).then(setBook, () => undefined);
  const strip = onShared && by?.maker ? <SharedStrip title={by.title} maker={by.maker} /> : null;

  return (
    <div className={`${styles.reader} ${drawerOpen && wide ? styles.withDrawer : ""} ${strip ? styles.withStrip : ""} ${held ? styles.held : ""}`}>
      {chrome ? strip : null}
      {chrome ? (
        <header className={styles.topbar}>
          <div className={styles.topRow}>
            <Link href={visiting ? TO_FEED.href : bookHref} prefetch={fetchAhead(visiting ? TO_FEED.href : bookHref)} className={styles.backLink} aria-label={visiting ? TO_FEED.says : `Back to ${bookTitle || "the book page"}`}>
              <ArrowLeftIcon size={22} />
            </Link>
            <p className={styles.title}>{bookTitle}</p>
            {by ? <CardMenu bookId={bookId} link={link} onGone={() => setFatal("missing")} /> : null}
            <p className={styles.counter}>
              {finOpen ? (
                "The end"
              ) : total ? (
                <>
                  Page {pos.page} <span className={styles.counterOf}>of {total}</span>
                  {activePanel ? <span className={styles.counterPanel}>Panel {panelIndex + 1} of {panels.length}</span> : null}
                </>
              ) : (
                " "
              )}
            </p>
            {FEATURES.share && !link ? <ShareButton book={subject ?? NOBODYS} part={partToShare(edition, book)} page={pageToShare} onChange={lookAgain} size="sm" className={`${styles.share} ${sharable ? "" : styles.unseen}`} /> : null}
          </div>
          {finOpen ? (
            // FIN keeps the tools row's box (empty, no control), so the counter and the page strip stay where they were
            <div className={styles.tools} aria-hidden="true" data-tools-empty="true" />
          ) : (
            <div className={styles.tools}>
              <div className={styles.modes} role="group" aria-label="Reading mode">
                <button type="button" className={styles.modeBtn} aria-pressed={mode === "page"} onClick={() => chooseMode("page")}>
                  <PageGlyph size={18} />
                  <span>Page</span>
                </button>
                <button type="button" className={styles.modeBtn} aria-pressed={mode === "panel"} onClick={() => chooseMode("panel")}>
                  <PanelsGlyph size={18} />
                  <span>Panels</span>
                </button>
              </div>
              <button
                ref={sourceButtonRef}
                type="button"
                className={styles.sourceBtn}
                aria-expanded={drawerOpen}
                aria-controls="source-drawer"
                onClick={toggleDrawer}
              >
                <SourcesIcon size={18} />
                <span>Sources</span>
              </button>
            </div>
          )}
        </header>
      ) : null}

      <div className={styles.body} id="main" role="main" ref={mainRef} tabIndex={-1} style={{ outline: "none" }}>
        <div
          ref={stageRef}
          className={`${styles.stage} ${accepted ? styles.stageInteractive : ""} ${zoomed ? styles.stageZoomed : ""}`}
          inert={finOpen}
          role="group"
          aria-roledescription="manga page"
          aria-label={total ? `Page ${pos.page} of ${total}` : "Manga page"}
        >
          {!edition || !current ? (
            <div className={styles.center}>
              <div className={styles.sheetFit}>
                <div className={styles.skeleton} aria-label="Loading page" role="img" />
              </div>
            </div>
          ) : accepted && page ? (
            <>
              <SvgPage key={`${editionId}:${page.page_number}`} svg={page.svg!} className={styles.art} onReady={rig.register} />
              {activePanel ? (
                <svg ref={rig.register} className={styles.mask} aria-hidden="true" preserveAspectRatio="xMidYMid meet">
                  <path
                    fillRule="evenodd"
                    d={`M-4000 -4000H5000V5500H-4000Z M${activePanel.polygon.map((p) => `${p.x} ${p.y}`).join(" L")}Z`}
                  />
                </svg>
              ) : null}
              <Transcript page={page} />
            </>
          ) : (
            <PageState
              canMake={book?.can_make === true}
              bookId={bookId}
              pageNumber={pos.page}
              total={total}
              edition={edition}
              page={page}
              missing={!!current.missing}
              error={current.error}
              retrying={retrying}
              retryHeld={retryState.held}
              retryNote={retryState.note}
              retryError={retryState.refusal}
              answered={answered}
              onRetry={retry}
              free={free}
              ways={ways}
              mine={book?.mine === true}
              way={visiting ? TO_FEED : undefined}
            />
          )}

          {mode === "page" && accepted && (zoomed || (scrolls && chipBeside)) ? (
            <div className={styles.viewTools}>
              {scrolls && chipBeside && atTop && view === "read" ? <p className={styles.viewHint}>Top of the page. Scroll down to read on.</p> : null}
              <div className={styles.viewButtons}>
                {zoomed ? (
                  <button type="button" className={styles.fitBtn} onClick={resetZoom}>
                    <ZoomReset />
                    {view === "whole" ? "Fit page" : "Reset zoom"}
                  </button>
                ) : null}
                {scrolls && chipBeside ? (
                  <button type="button" className={styles.fitBtn} aria-pressed={view === "whole"} onClick={toggleView}>
                    <PageIcon />
                    {view === "whole" ? "Read size" : "Whole page"}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {finOpen ? (
          <Fin
            title={bookTitle || "This manga"}
            pages={drawnPages}
            missing={Math.max(0, total - drawnPages)}
            lastPageSvg={accepted && page ? page.svg : null}
            bookHref={bookHref}
            nextHref={nextMangaHref(bookId)}
            feedHref={feedHref(bookId)}
            save={canSave(book) ? <SaveButton bookId={bookId} saved={saves[bookId] ?? book.saved === true} mine={false} bookHref={bookHref} next={link && feedHref(bookId)} onChange={(saved) => keepSave(bookId, saved)} /> : null}
            share={book?.mine && !link && canShare(book) ? <ShareButton book={book} part={partToShare(edition, book)} onChange={lookAgain} size="lg" /> : null}
            madeBy={book ? { mine: book.mine, owner_handle: book.owner_handle } : visiting ? { mine: false, owner_handle: null } : null}
          />
        ) : null}

        {drawerOpen ? (
          <>
            {!wide ? <div className={styles.scrim} onClick={toggleDrawer} aria-hidden="true" /> : null}
            <aside id="source-drawer" className={styles.drawer} aria-label={`Sources for page ${pos.page}`}>
              <SourceDrawer
                ref={drawerHeadingRef}
                page={page}
                pageNumber={pos.page}
                bookId={bookId}
                from={readerHref}
                activePanel={activePanel?.id ?? null}
                debug={debug}
                canSeeSource={book?.can_see_source === true}
                onClose={toggleDrawer}
              />
            </aside>
          </>
        ) : null}
      </div>

      {chrome ? (
        <footer className={styles.bottombar}>
          <button type="button" className={styles.navBtn} onClick={prev} disabled={atStart && !finOpen} aria-label={mode === "panel" ? "Previous panel" : "Previous page"}>
            <ChevronLeftIcon size={22} />
            <span>Previous</span>
          </button>
          {edition && total ? (
            <div className={styles.middle} ref={midRef}>
              {ticksAreButtons(midW - PICKER_BTN_W, total) ? (
                <ol className={styles.ticks} aria-label="Pages">
                  {Array.from({ length: total }, (_, i) => {
                    const n = i + 1;
                    const st = edition.pages.find((p) => p.page_number === n)?.status ?? "pending";
                    const label = pageLabel(n, st);
                    return (
                      <li key={n}>
                        <button
                          type="button"
                          className={`${styles.tick} ${styles[`tick_${st}`]}`}
                          data-read={finOpen || n < pos.page ? "true" : undefined}
                          aria-current={!finOpen && n === pos.page ? "page" : undefined}
                          aria-label={label}
                          title={label}
                          onClick={() => goToPage(n)}
                        />
                      </li>
                    );
                  })}
                </ol>
              ) : stripFits(midW - PICKER_BTN_W - (chipInBar ? CHIP_BTN_W : 0), total) ? (
                // too many pages for 44 px buttons: a picture of the book, only when it fits; the picker is the control
                <div className={styles.strip} role="img" aria-label={finOpen ? `All ${total} pages read` : `Page ${pos.page} of ${total}`}>
                  {Array.from({ length: total }, (_, i) => {
                    const n = i + 1;
                    const st = edition.pages.find((p) => p.page_number === n)?.status ?? "pending";
                    return (
                      <span
                        key={n}
                        className={`${styles.seg} ${styles[`tick_${st}`]}`}
                        data-read={finOpen || n < pos.page ? "true" : undefined}
                        data-current={!finOpen && n === pos.page ? "true" : undefined}
                      />
                    );
                  })}
                </div>
              ) : null}
              {chipInBar ? (
                <button type="button" className={styles.pickerBtn} aria-pressed={view === "whole"} onClick={toggleView}>
                  <PageIcon />
                  {view === "whole" ? "Read size" : "Whole page"}
                </button>
              ) : null}
              <button
                ref={pickerButtonRef}
                type="button"
                className={styles.pickerBtn}
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                aria-label={`All pages. Page ${pos.page} of ${total}`}
                onClick={() => setPickerOpen((o) => !o)}
              >
                <GridIcon size={20} />
                <span className={styles.pickerWide}>All pages</span>
                <span className={styles.pickerNarrow}>All</span>
              </button>
            </div>
          ) : (
            <span />
          )}
          <button type="button" className={styles.navBtn} onClick={next} disabled={finOpen || (atEnd && !finReady)} aria-label={mode === "panel" ? "Next panel" : "Next page"}>
            <span>Next</span>
            <ChevronRightIcon size={22} />
          </button>
        </footer>
      ) : null}

      {pickerOpen && edition && total ? (
        <PagePicker
          groups={groupPages(edition.pages, total, edition.book?.sections)}
          current={pos.page}
          total={total}
          onSelect={(n) => {
            setPickerOpen(false);
            goToPage(n);
            pickerButtonRef.current?.focus();
          }}
          onClose={() => {
            setPickerOpen(false);
            pickerButtonRef.current?.focus();
          }}
        />
      ) : null}

      <p className="sr-only" aria-live="polite">
        {total ? `Page ${pos.page} of ${total}` : ""}
      </p>
      {debug && page?.svg_hash ? (
        <p className={styles.debugBadge}>
          {page.renderer_version} {page.svg_hash.slice(0, 12)}
        </p>
      ) : null}
    </div>
  );
}

const TO_FEED: Way = { href: "/feed", says: FEED.go };

const reloadButton = () => (
  <button type="button" className="btn" onClick={() => window.location.reload()}>
    Reload
  </button>
);

/** The reader with no manga in it: why, and the way on. */
const readerEndScreen = (lines: string[], way: Way, first?: React.Ref<HTMLParagraphElement>, reload = false) => (
  <div className={styles.reader}>
    <div className={styles.fatal}>
      {lines.map((line, i) => (
        <p key={i} ref={i === 0 ? first : undefined} tabIndex={i === 0 ? -1 : undefined}>
          {line}
        </p>
      ))}
      <div className={styles.fatalWays}>
        {reload ? reloadButton() : null}
        <Link href={way.href} prefetch={fetchAhead(way.href)} className="btn btn-ink">
          {way.says}
        </Link>
      </div>
    </div>
  </div>
);

/** What a visitor sees where the shared manga does not open. When nobody could say why, it can be there after a reload. */
export const sharedEndScreen = (kind: ReaderEndKind, first?: React.Ref<HTMLParagraphElement>) =>
  readerEndScreen(kind === "missing" ? [NOT_HERE.title, notFoundLine(FEATURES)] : readerEnd(kind, false, false).lines, TO_FEED, first, kind === "load");

/** The page's lettering in reading order: the text alternative for the drawn page. */
function Transcript({ page }: { page: EditionPage }) {
  const panels = transcript(page);
  return (
    <section className="sr-only" aria-label={`Text of page ${page.page_number}`}>
      <ol>
        {panels.map(({ panel, number, texts }) => (
          <li key={panel.id}>
            Panel {number}.
            {texts.map((t) => (
              <p key={t.index}>
                {voiceLabel(t.kind, t.speaker, page.speakers)}: {t.text}
              </p>
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** An edition that belongs to another book than the route's: shown as not here. */
export function wrongBook(edition: Pick<EditionDetail, "book_id">, bookId: string): boolean {
  return edition.book_id !== bookId;
}

/** What a refused press is told (`now`: just now): read out, and it takes the focus of the button, which is gone or was off while the server was asked. */
export function Answer({ now, children }: { now: boolean; children: React.ReactNode }) {
  const box = useTakesFocus(now);
  return (
    <div ref={box} tabIndex={-1} className={styles.why} role={now ? "alert" : undefined}>
      {children}
    </div>
  );
}

/** Why a free manga cannot go on, in the sheet's own text: the book page's words. */
function FreeWhy({ view, block }: { view: FreeView; block: NonNullable<FreeView["block"]> }) {
  const w = wordsOf(block, view);
  return (
    <Answer now={view.said}>
      <p className={styles.reason}>{[w.title, ...w.more].join(" ")}</p>
      {w.soft.length > 0 ? <p>{w.soft.join(" ")}</p> : null}
    </Answer>
  );
}

export function PageState({
  canMake,
  bookId,
  pageNumber,
  total,
  edition,
  page,
  missing,
  error,
  retrying,
  retryHeld,
  retryNote,
  retryError,
  answered = true,
  onRetry,
  free = null,
  ways = ONLY_OURS,
  mine = true,
  way = { href: `/books/${bookId}`, says: "Back to the book" },
}: {
  /** Drawing costs money: only the person who may make this manga is offered Retry or Resume. */
  canMake: boolean;
  pageNumber: number;
  total: number;
  edition: EditionDetail;
  page: EditionPage | null;
  missing: boolean;
  bookId: string;
  error?: string;
  /** A request is out. */
  retrying: boolean;
  /** Retry is off: a request is out, or the reader is finding out whether a drawing started (retryCheck.ts). */
  retryHeld: boolean;
  /** What the reader knows while it finds out (words.ts START_*), or null. The button that went off points at it. */
  retryNote: string | null;
  /** The server's own sentence about a refused press, or null. */
  retryError: string | null;
  /** That refusal is the answer to a press on this page just now. */
  answered?: boolean;
  onRetry: (kind: RetryKind) => void;
  /** The free pages of a member who may make this manga (the book page's words are said here too); null for everyone else. */
  free?: FreeView | null;
  /** On whose key it can go on. There is room for one button here, the main one; the book page has both. */
  ways?: Ways;
  /** The person made this manga: the line of a manga that waits speaks of "yours". */
  mine?: boolean;
  /** The way out: the book page, or the feed for whoever was sent a link. */
  way?: Way;
}) {
  const hints = useOperatorHints();
  const active = isActive(edition.status);
  const block = free?.block ?? null;
  // a run on the person's own key says nothing about free pages or about PanelSummary's account
  const ownRun = edition.lane === "own_key";
  const told = ownRun ? null : free;
  const rests = canMake && !active && edition.status !== "complete";
  const own = ways.first === "own" ? ways.own : null;
  // a button the server would refuse is not there: its reason stands in its place
  const canResume = rests && (own ? own.does === "draw" : !block);
  const failedCount = edition.pages.filter((p) => p.status === "failed").length;
  // a free manga that waits for its turn (or was cut when making closed): nothing of it is being drawn or planned now
  const line = inLine(edition) && edition.queue ? queueLine(edition.queue, mine) : null;
  const reasonOf = (raw: string | null | undefined) => (told || ownRun ? memberReason(raw) : plainReason(raw));
  const reasonWhy = own?.does === "wait" ? own.why : block;
  const why = rests && reasonWhy ? <FreeWhy view={{ state: null, now: 0, ...free, block: reasonWhy, said: own?.does === "wait" ? !!own.said : !!free?.said }} block={reasonWhy} /> : null;
  // no key in this browser, or a wrong one: Settings has the way on
  const toKey =
    rests && (own?.does === "add" || own?.does === "check") ? (
      <>
        {own.does === "add" ? <p className={styles.reason}>{OWN_KEY.noKey}</p> : null}
        <Link href={KEY_SETTINGS} prefetch={fetchAhead(KEY_SETTINGS)} className="btn">
          {own.does === "add" ? OWN_KEY.addKey : OWN_KEY.checkKey}
        </Link>
      </>
    ) : null;
  const resumeLabel = !own ? "Resume drawing" : ownRun || !ways.ours ? OWN_KEY.keep : OWN_KEY.keepOwn;
  let tone: "pencil" | "redpen" = "pencil";
  let title: string;
  let body: React.ReactNode = null;
  let action: React.ReactNode = null;

  if (error) {
    tone = "redpen";
    title = "This page could not be loaded";
    body = (
      <>
        <p>{error}</p>
        <p>{hints ? "Check that the server is running, then reload this page." : "Reload this page to try again."}</p>
      </>
    );
    action = reloadButton();
  } else if (missing || !page) {
    title = total ? `Page ${pageNumber} is not planned` : (line ?? "The pages are still being planned");
    body = line ? <p>This view refreshes on its own.</p> : <p>{active ? `${stageLine(edition.status, edition.pages, total)}. This view refreshes on its own.` : "This edition has no such page."}</p>;
  } else if (page.status === "failed") {
    tone = "redpen";
    title = "This page could not be drawn";
    const reason = reasonOf(page.error?.message);
    // a visitor is told the title and the count only: the reason is hidden from them, and the way on is the maker's
    body = !canMake ? (
      <>{failedCount > 1 ? <p>{plural(failedCount, "page")} in this book could not be drawn.</p> : null}</>
    ) : (
      <>
        {reason.plain !== `${title}.` ? <p className={styles.reason}>{reason.plain}</p> : null}
        {/* the engine's own text is for the person who runs the site */}
        {!free && reason.detail ? <p className={styles.detail}>Technical detail: {reason.detail}</p> : null}
        {failedCount > 1 ? <p>{plural(failedCount, "page")} in this book could not be drawn.</p> : null}
        {active ? (
          <p>
            {line ??
              (edition.status === "drawing"
                ? "The rest of the book is still being drawn. You can retry this page when it finishes."
                : "Drawing is starting again, and this page will be tried again.")}
          </p>
        ) : null}
        {why}
        {canResume && own ? <p>{OWN_KEY.eachPage}</p> : told && canResume ? <p>{freeRetryNote(failedCount, told.state?.left ?? null)}</p> : null}
      </>
    );
    if (toKey) action = toKey;
    if (canResume) {
      // keyed by page and by who pays: a page turn, or another payer, is a new button, so its 400 ms guard starts again (ReaderPaidButton.tsx)
      action = (
        <ReaderPaidButton
          key={`retry:${pageNumber}:${ways.first}`}
          again={PAID_AGAIN.retry}
          className="btn btn-redpen"
          onPress={() => onRetry("retry")}
          disabled={retryHeld}
          describedBy={retryHeld && retryNote ? START_NOTE_ID : undefined}
        >
          {retrying ? "Retrying" : own ? OWN_KEY.retryOwn : "Retry failed pages"}
        </ReaderPaidButton>
      );
    }
  } else {
    title = page.status === "drawing" && !line ? `Page ${pageNumber} is being drawn` : `Page ${pageNumber} is waiting to be drawn`;
    const ranOut = told ? freeStop(edition, told) : null;
    const ofOwnKey = canMake ? ownStop(edition) : null;
    const stopLines = !ranOut && !ofOwnKey && !active && edition.status === "failed" && edition.provider_stop ? providerStopLines(edition.provider_stop, 0, hints) : null;
    const drawn = edition.pages.filter((p) => p.status === "accepted").length;
    body = line ? (
      <>
        <p className={styles.reason}>{line}</p>
        <p>It will appear here as soon as it is ready. This view refreshes on its own.</p>
      </>
    ) : active ? (
      <p>It will appear here as soon as it is ready. This view refreshes on its own.</p>
    ) : ofOwnKey ? (
      <>
        <p className={styles.reason}>{ofOwnKey.title}</p>
        {ofOwnKey.next ? <p>{ofOwnKey.next}</p> : null}
        {why}
      </>
    ) : ranOut && told ? (
      <>
        {/* out of ink: the reason itself, with the time it ends. Else what happened, and the reason only when that does not say it already */}
        {ranOut.kind === "ink" ? why : <p className={styles.reason}>{freeStopTitle(edition, told)}</p>}
        {freeStopRest(ranOut, edition) ? <p>{freeStopRest(ranOut, edition)}</p> : null}
        {ranOut.kind === "ink" || stopSaysWhy(ranOut, block) ? null : why}
      </>
    ) : told ? (
      <>
        <p>Drawing stopped before this page.</p>
        {why ?? <p>{freeStoppedNote(drawn, total, told.state?.left ?? null, true)}</p>}
      </>
    ) : stopLines ? (
      <>
        <p className={styles.reason}>{stopLines.title}. Nothing was sent for this page.</p>
        <p>{stopLines.next}</p>
        {stopLines.detail ? <p className={styles.detail}>Technical detail: {stopLines.detail}</p> : null}
      </>
    ) : (
      <>
        <p>Drawing stopped before this page.</p>
        {why}
      </>
    );
    if (toKey) action = toKey;
    if (canResume) {
      action = (
        <ReaderPaidButton
          key={`resume:${pageNumber}:${ways.first}`}
          again={own ? PAID_AGAIN.keep : PAID_AGAIN.resume}
          className="btn"
          onPress={() => onRetry("resume")}
          disabled={retryHeld}
          describedBy={retryHeld && retryNote ? START_NOTE_ID : undefined}
        >
          {retrying ? "Resuming" : resumeLabel}
        </ReaderPaidButton>
      );
    }
  }

  return (
    <div className={styles.center}>
      <div className={styles.sheetFit}>
        <Sheet tone={tone} busy={page?.status === "drawing" || (active && page?.status === "pending")} className={styles.stateSheet}>
          <div className={styles.stateText} role="status">
            <p className={styles.stateTitle}>{title}</p>
            {body}
            {action}
            {canMake && retryNote ? (
              <p id={START_NOTE_ID} className={styles.reason}>
                {retryNote}
              </p>
            ) : null}
            {canMake && retryError ? (
              <Answer now={answered}>
                <p className={styles.reason}>{retryError}</p>
              </Answer>
            ) : null}
            <Link href={way.href} prefetch={fetchAhead(way.href)} className={styles.stateBack}>
              {way.says}
            </Link>
          </div>
        </Sheet>
      </div>
    </div>
  );
}
