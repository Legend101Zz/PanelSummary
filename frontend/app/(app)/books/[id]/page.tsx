"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ApiError,
  approvePlan,
  cancelEdition,
  generateEdition,
  continueEdition,
  getBook,
  getBookParts,
  getEdition,
  getPreflight,
  getStatus,
  isActive,
  isDrawn,
  listEditions,
  loadPage,
  redrawPage,
  resumeEdition,
  type BookDetail,
  type BookParts,
  type Edition,
  type EditionDetail,
  type EditionScope,
  type GenerateBody,
  type Lane,
  type Preflight,
  type ServerStatus,
  type WhoPays,
} from "@/lib/api";
import { createInOrder, useComeBack, useMedia, useNow, usePoll } from "@/lib/hooks";
import { continuePage, readPosition } from "@/lib/position";
import { rememberLast } from "@/lib/view";
import { drawWith, readReviewPlan, type DrawWith } from "@/lib/prefs";
import { useOperatorHints } from "@/lib/operator";
import { isSiteOwner, mayUseOwnKey, useMe, useSignedIn } from "@/lib/me";
import { OUT_OF_INK_SAID, OWN_KEY, PAID_AGAIN, WITH_OURS, bookLoadErrorLine, bookOfflineLine, readButton, shelfLabel } from "@/lib/words";
import { BottomBar, Button, KeyIcon, Notice, PaidButton, PencilIcon, StepList, TextLink } from "@/components/ui";
import { PAIR, useRelay } from "@/components/relay/relay";
import { sendWith } from "@/components/relay/sendWith";
import { BookHero, heroMadeBy, type HeroState } from "@/components/book/BookHero";
import { BookSkeleton } from "@/components/book/BookSkeleton";
import { ChoiceTotals, ChooseSections } from "@/components/book/ChooseSections";
import { EstimateCard, UnreadableCard } from "@/components/book/EstimateCard";
import { OutOfInk, type FreeView } from "@/components/book/FreePages";
import { FREE_ASK_MS, blockRow, freeDoor, freeRefusal, goOnBlock, isFreeMember, isStart, lastFreeStart, mayEnd, refusalAfter, type FreeRefusal } from "@/components/book/freeLogic";
import { drawsFrom, goOnAnswer, newMangaBy, oneWay, ownDoor, waysOn, whoPays } from "@/components/book/goOn";
import type { OwnBefore } from "@/components/book/OwnEstimate";
import { AddKeyButton, type OwnRunView } from "@/components/book/OwnKeyRun";
import { useFree } from "@/components/book/useFree";
import { useFlip } from "@/components/book/flip";
import { PlanReview } from "@/components/book/PlanReview";
import { PagesGrid } from "@/components/book/PagesGrid";
import { ContinueNext, PartsList } from "@/components/book/Parts";
import { About, Contents } from "@/components/book/ContentsAbout";
import { RunPanel, runLiveLine, type Pending, type RunState } from "@/components/book/RunPanel";
import { BarReason, PhoneBarContent } from "@/components/book/PhoneBarContent";
import { HiddenNote } from "@/components/book/HiddenNote";
import { KeepPrivate } from "@/components/book/KeepPrivate";
import { RemoveBook } from "@/components/book/RemoveBook";
import { VisitorBook } from "@/components/book/VisitorBook";
import { bookView } from "@/components/shelf/views";
import { BookNotFound } from "@/components/shelf/NotFoundScreen";
import { phoneBar } from "@/components/book/phoneBar";
import { editionReads } from "@/components/book/editionReads";
import { EDITIONS_STALL_MS, PARTS_WAIT_MS, afterFailedLoad, bookGate, bookPageState, bookReady, inLine, partsReady, type LoadError } from "@/components/book/pageState";
import {
  actionErrorText,
  afterStop,
  codedSentence,
  continueBody,
  continueRefusalText,
  estimateFor,
  showParts,
  generateOffReason,
  limitState,
  resultEstimate,
  scopeOf,
  stopAnswer,
  stopErrorAfter,
  stopErrorFor,
  stopErrorText,
  stopRun,
  stopSettled,
  stopStillAsked,
  usageOf,
  WHOLE_BOOK,
  type ActionKind,
  type Choice,
  type EditionEstimate,
  type ScopedEstimate,
  type StopError,
} from "@/components/book/bookLogic";
import {
  RUN_LOAD_MS,
  RUN_LOOK_MS,
  START_NOTE_ID,
  afterEdition,
  afterLoad,
  afterLook,
  afterStart,
  barResultUp,
  beforeFor,
  discountEarlyLook,
  holdsPaidButtons,
  loadOnce,
  lookOnce,
  refusalsShown,
  RESULT_LINE_MS,
  runFound,
  saidByCheck,
  settleRefusal,
  startBarLine,
  startNote,
  startRun,
  type CheckKind,
  type FlowDeps,
  type PaidKind,
  type PressOutcome,
  type StartCheck,
} from "@/components/book/startCheck";
import { StatusRegions } from "@/components/book/StatusRegions";
import styles from "@/components/book/Book.module.css";

export default function BookPage() {
  const { id: bookId } = useParams<{ id: string }>();
  // A phone: 820 px and below, where the app shows its tab bar (the phone layout of the design).
  const narrow = useMedia("(max-width: 820px)");
  // only the person who runs the site is told to check the server
  const hints = useOperatorHints();
  const signedIn = useSignedIn();
  const [book, setBook] = useState<BookDetail | null>(null);
  const [edition, setEdition] = useState<EditionDetail | null>(null);
  const [editionsLoaded, setEditionsLoaded] = useState(false);
  // the editions request failed (not an empty answer): the book's editions are not known, so the page says so and offers Try again
  const [editionsFailed, setEditionsFailed] = useState(false);
  const [loadError, setLoadError] = useState<LoadError>(null);
  // the dialog that removes the book is open: what it says is not taken away with the page behind it
  const [removing, setRemoving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  // A press the server refused with a code of the free pages (a member's): the reason takes the place of the button. It ends as refusalAfter says.
  const [refused, setRefused] = useState<FreeRefusal | null>(null);
  // A press was refused with a code: only a member gets one, so this says who is here when nothing else does.
  const [provenMember, setProvenMember] = useState(false);
  // A Stop the server did not take. It is not a paid press's error: no check hides it or clears it. It ends with the run it was about (stopErrorAfter).
  const [stopError, setStopError] = useState<StopError | null>(null);
  // The Stop whose answer still counts: the next Stop, a paid press and the end of its run each change this, so a late answer says nothing about another run.
  const stopCount = useRef(0);
  // The phone bar's result line ("No new drawing found") is up for 6 s after the look, and goes when the choice changes or a press goes out.
  const [resultArmed, setResultArmed] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  // whose key the press that is out draws with: the page can hold a button for each
  const [goingOn, setGoingOn] = useState<"own" | "ours">("ours");
  // Where the person may choose, Settings says who draws. A press on this page changes it for this page only.
  const [drawHere, setDrawHere] = useState<DrawWith | null>(null);
  const [redrawing, setRedrawing] = useState<number | null>(null);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  // undefined = not asked yet; null = no estimate (older backend or an error): the panel is hidden and Generate still works.
  const [whole, setWhole] = useState<Preflight | null | undefined>(undefined);
  // The estimate of the chosen scope, kept with the scope it was asked for (its scopeKey): it shows only for that scope, so it leaves in
  // the same render as the choice changes, and a late answer for an earlier choice is never shown.
  const [scoped, setScoped] = useState<ScopedEstimate | null>(null);
  const [choice, setChoice] = useState<Choice>(WHOLE_BOOK);
  const [chooserOpen, setChooserOpen] = useState(false);
  // The estimate the finished run's summary compares with, kept with the edition it was asked for: it is asked for after the page is drawn,
  // its row is held until it answers or fails, and the next part never shows it.
  const [resultHeld, setResultHeld] = useState<EditionEstimate | null>(null);
  const [coverSvg, setCoverSvg] = useState<string | null>(null);
  const [lastRead, setLastRead] = useState<number | null>(null);
  const [localStop, setLocalStop] = useState(false);
  // D39: the parts of the book as one series, and the Continue control.
  const [parts, setParts] = useState<BookParts | null>(null);
  // The parts arrive with the page (they grow the top): `partsAnswered` once the request answered or failed; `partsWaitedOut` if it stays silent.
  const [partsAnswered, setPartsAnswered] = useState(false);
  const [partsWaitedOut, setPartsWaitedOut] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [continueRefusal, setContinueRefusal] = useState<string | null>(null);
  // After a paid request that may have started a run (startCheck.ts): while the page finds out, the paid buttons are off and a note says so.
  const [check, setCheck] = useState<StartCheck | null>(null);
  const checkRef = useRef<StartCheck | null>(null);
  const checkCount = useRef(0);
  // The one paid request that is out, whichever button sent it (the ref is set before the first await; the state turns the other paid buttons off).
  const sendingRef = useRef<PaidKind | null>(null);
  const [sending, setSending] = useState<PaidKind | null>(null);
  // When the last look that counted began: a look is the second one only a full poll interval after it.
  const lastCountedLook = useRef(0);
  // Changes when the person leaves the page or opens another book: what an earlier press or check was waiting for is then dropped.
  const epoch = useRef(0);
  // Every read of an edition goes through here, so an answer older than what the page shows is dropped (editionReads.ts).
  const reads = useRef(editionReads(getEdition));
  const initialReady = useRef<boolean | null>(null);
  const chose = useRef(false);
  // The chooser opens by itself for a book over the limit; the page below slides only for what the person does (a click, a pick).
  const [touched, setTouched] = useState(false);
  const lowerRef = useRef<HTMLDivElement>(null);

  // ---- loading ---------------------------------------------------------------
  // How often Keep private was answered: a book that was asked for before that does not know it yet.
  const choices = useRef(0);
  /** Keep private was pressed and is on its way to this. */
  const [turning, setTurning] = useState<BookDetail["turning"]>();
  const [askBook] = useState(createInOrder);
  const loadBook = useCallback(async () => {
    const before = choices.current;
    const isNews = askBook();
    try {
      const found = await getBook(bookId);
      if (!isNews()) return;
      setBook((b) => (b && choices.current !== before ? { ...found, visibility: b.visibility, hasLink: b.hasLink } : found));
      setLoadError(null);
    } catch (e) {
      if (!isNews()) return;
      setLoadError((before) => afterFailedLoad(before, e));
      setBook((b) => b && { ...b, hasLink: undefined }); // the share menu may have made one since
    }
  }, [bookId, askBook]);
  // a book that this person can draw more of has a taller page: the next loading view is sized by the last one
  const readerOnly = book ? bookView(book) !== "maker" : null;
  useEffect(() => {
    if (readerOnly !== null) rememberLast("book", readerOnly ? "other" : null);
  }, [readerOnly]);
  const gone = loadError?.kind === "notfound";
  const me = useMe();
  const relay = useRelay();
  // A 404 to anything about the book may mean that the book went (removed in another tab): the book itself is asked. A 401 or 403 means that the
  // person signed out, or may not do this any more: the app asks who is here as well, and the page turns into what they may see.
  const refreshMe = me.refresh;
  const askIfGone = useCallback(
    (e: unknown) => {
      if (!(e instanceof ApiError)) return;
      const notAllowed = e.status === 401 || e.status === 403;
      if (notAllowed) void refreshMe();
      if (notAllowed || e.status === 404) void loadBook();
    },
    [loadBook, refreshMe],
  );
  const editionsNow = useCallback(
    () =>
      listEditions(bookId).catch((e) => {
        askIfGone(e);
        throw e;
      }),
    [bookId, askIfGone],
  );

  const applyEdition = useCallback((next: EditionDetail) => {
    if (!reads.current.take(next)) return;
    if (!stopStillAsked(next)) setLocalStop(false);
    if (initialReady.current === null) initialReady.current = isDrawn(next.pages, 1);
    setEdition(next);
    // With its first page a newer part is the one that others see (backend/app/feed.py). The book may have been asked for before that.
    if (isDrawn(next.pages, 1)) setBook((b) => (b && (b.feed_edition_id ?? "") < next.id ? { ...b, feed_edition_id: next.id, undrawn: false } : b));
    setEditionsLoaded(true);
    setRefused((r) => (r && !isStart(r.kind) ? refusalAfter(r, goOnAnswer(r, next), Date.now()) : r));
  }, []);

  const loadEdition = useCallback(
    async (editionId?: string) => {
      const id = editionId ?? (await listEditions(bookId))[0]?.id;
      if (!id) {
        setEditionsLoaded(true);
        return;
      }
      applyEdition(await reads.current.read(id));
    },
    [bookId, applyEdition],
  );

  // ---- a paid request that may have started a run ----------------------------------------------------------
  // The one place that changes the check. When the new check shows that a run exists (the check is over because it was found, or it loads
  // the run), every refusal and error of a paid press goes: whichever way the run was found, none can stay on the page and say it did not start.
  const changeCheck = useCallback((next: StartCheck | null) => {
    checkRef.current = next;
    setCheck(next);
    if (runFound(next)) {
      setActionError(null);
      setRefusal(null);
      setContinueRefusal(null);
      setRefused(null);
    }
  }, []);
  // The person left the page or opened another book: nothing from an earlier press may reach the page, and the page is as new.
  useEffect(() => {
    epoch.current += 1;
    reads.current = editionReads(getEdition);
    sendingRef.current = null;
    setSending(null);
    changeCheck(null);
    setPending(null);
    setRedrawing(null);
    setContinuing(false);
    setStopError(null);
    setRefused(null);
    setDrawHere(null);
    return () => {
      epoch.current += 1;
    };
  }, [bookId, changeCheck]);
  // What the engine (startCheck.ts) asks and applies for one press or one check: dropped once the person left or the check is over.
  const flowFor = useCallback(
    (checkId: number | null): FlowDeps => {
      const mine = epoch.current;
      return {
        fetch: (id) => reads.current.read(id),
        apply: applyEdition,
        stale: () => epoch.current !== mine || (checkId !== null && checkRef.current?.id !== checkId),
      };
    },
    [applyEdition],
  );
  const lookBusy = useRef(false);
  const lookNow = useCallback(async () => {
    const c = checkRef.current;
    if (!c || (c.phase !== "looking" && c.phase !== "none") || lookBusy.current) return;
    lookBusy.current = true;
    try {
      const looksBefore = c.phase === "looking" ? c.looks : 0;
      const startedAt = Date.now();
      const asked = await lookOnce({ before: c.before, looks: looksBefore }, { ...flowFor(c.id), list: editionsNow });
      const outcome = discountEarlyLook(asked, looksBefore, startedAt - lastCountedLook.current);
      if (outcome.kind === "again" && outcome.looks > looksBefore) lastCountedLook.current = startedAt;
      const now = checkRef.current;
      if (!now || now.id !== c.id || (now.phase !== "looking" && now.phase !== "none")) return;
      const next = afterLook(now, outcome);
      if (next !== undefined) changeCheck(next);
    } finally {
      lookBusy.current = false;
    }
  }, [editionsNow, flowFor, changeCheck]);
  const loadNow = useCallback(async () => {
    const c = checkRef.current;
    if (!c || c.phase !== "loading") return;
    const outcome = await loadOnce(c.editionId, flowFor(c.id));
    const next = afterLoad(c, outcome);
    if (next !== undefined && checkRef.current?.id === c.id) changeCheck(next);
  }, [flowFor, changeCheck]);
  // Keep asking, at the page's own pace: for an accepted edition that did not load, and for a run that cannot be seen. A look that finds
  // nothing is asked once more before the page says so, then now and then, so a run still being made is not left unreported.
  usePoll(loadNow, RUN_LOAD_MS, check?.phase === "loading");
  usePoll(lookNow, RUN_LOOK_MS, check?.phase === "looking" || check?.phase === "none");
  // The page's own edition (its polls, another tab's run) may show the run before the check does.
  useEffect(() => {
    const next = afterEdition(check, edition);
    if (next !== undefined) changeCheck(next);
  }, [check, edition, changeCheck]);
  // The result line of a finished look: up for as long as "Press again" is, gone when the choice changes or a press goes out.
  const noneId = check?.phase === "none" ? check.id : null;
  useEffect(() => {
    if (noneId === null) {
      setResultArmed(false);
      return;
    }
    setResultArmed(true);
    const t = setTimeout(() => setResultArmed(false), RESULT_LINE_MS);
    return () => clearTimeout(t);
  }, [noneId]);
  useEffect(() => setResultArmed(false), [choice]);
  useEffect(() => {
    if (sending !== null) setResultArmed(false);
  }, [sending]);

  useEffect(() => {
    loadBook();
    loadEdition().catch(() => setEditionsFailed(true));
    getStatus().then(setStatus);
  }, [loadBook, loadEdition]);

  // The page draws its top once, when the book and its editions have both answered (bookReady). A book whose editions never answer
  // does not keep the skeleton for ever: after EDITIONS_STALL_MS it says the book could not be loaded, with Try again. So does one whose
  // editions request failed: the editions are not known, and a page drawn without them would offer Generate manga on a book that may have a manga.
  const waitingForEditions = book !== null && !editionsLoaded;
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!waitingForEditions) {
      setStalled(false);
      return;
    }
    const t = setTimeout(() => setStalled(true), EDITIONS_STALL_MS);
    return () => clearTimeout(t);
  }, [waitingForEditions, stalled]); // Try again clears `stalled`, which starts the wait again
  const gate = bookGate(book, editionsLoaded, stalled, editionsFailed);

  useEffect(() => {
    document.title = `${gone ? "Book not found" : (book?.title ?? "Book")} | PanelSummary`;
  }, [book?.title, gone]);

  const parsing = book !== null && (book.status === "uploaded" || book.status === "parsing");
  usePoll(loadBook, 2000, parsing && !gone);
  const active = isActive(edition?.status);
  usePoll(() => (edition ? loadEdition(edition.id).catch(askIfGone) : undefined), 2000, !!edition && active && !gone);
  // A page opened before Generate (another tab) must notice a run that starts elsewhere: ask for the editions while none is shown.
  // It rests while a check is on (the check asks for the same list), and an edition it finds but cannot load is a run the page knows of: the
  // paid buttons go off and the page keeps asking for it, as after an accepted press (the book may already have a finished manga).
  const watchForRun = book?.status === "parsed" && editionsLoaded && !edition && check === null && !gone;
  const lookForRun = useCallback(async () => {
    const mine = epoch.current;
    const first = (await editionsNow())[0];
    if (!first || epoch.current !== mine || checkRef.current) return;
    try {
      await loadEdition(first.id);
    } catch {
      if (epoch.current === mine && !checkRef.current) changeCheck({ id: ++checkCount.current, kind: "found", phase: "loading", editionId: first.id });
    }
  }, [editionsNow, loadEdition, changeCheck]);
  usePoll(lookForRun, 5000, watchForRun);
  useEffect(() => {
    if (!watchForRun) return;
    const on = () => lookForRun().catch(() => undefined);
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [watchForRun, lookForRun]);
  // ---- a member's free pages (step 3b). The site owner has none of this: `member` is false, and nothing more is asked ---------------------
  const start = lastFreeStart(whole, scoped);
  const siteOwner = me.status === "ready" && isSiteOwner(me);
  const memberKnown = isFreeMember({ ready: me.status === "ready", siteOwner }, start, edition?.lane, provenMember);
  const member = memberKnown === true;
  const { state: free, ask: askFree } = useFree(member && !!book?.can_edit, active);
  // a run is timed by the second; at rest a member's page only watches for the end of the day
  const now = useNow(active ? 1000 : 30_000, active || member);
  const ours: Lane = siteOwner ? "owner" : "free";
  const stopping = active && (localStop || pending === "cancel" || !!edition?.job?.cancel_requested);
  useEffect(() => {
    if (!active) setLocalStop(false);
  }, [active]);
  // The run a Stop was about has ended, or shows that it is stopping: its error is over, not only hidden, and so is a Stop that has no answer yet.
  useEffect(() => {
    if (!edition) return;
    if (stopSettled(edition)) stopCount.current += 1;
    setStopError((e) => stopErrorAfter(e, { edition }));
  }, [edition]);

  // ---- estimate (A) and scope (6A) ------------------------------------------------
  // The estimate is the maker's: nobody who may not edit the book asks for it (the server answers them 404).
  const needsPreflight = book?.status === "parsed" && book.can_edit && editionsLoaded && !edition;
  // the whole book's estimate and the chosen part's are each asked for again (a member who comes back, a reason that may have ended)
  const [askWhole] = useState(createInOrder);
  const [askPart] = useState(createInOrder);
  useEffect(() => {
    if (!needsPreflight || whole !== undefined) return;
    let live = true;
    const take = askWhole();
    getPreflight(bookId).then((p) => live && take() && setWhole(p));
    return () => {
      live = false;
    };
  }, [needsPreflight, whole, bookId, askWhole]);

  const limits = whole?.limits ?? status?.limits ?? null;
  const wholeUsage = book ? usageOf(book, null) : null;
  const wholeBlocked = whole ? !whole.within_limits : limits && wholeUsage ? !limitState(wholeUsage, limits).inside : false;

  // A book over the limit: the viewer must choose, so the chooser opens by itself, on sections (or a range when there is one section).
  useEffect(() => {
    if (!book || !wholeBlocked || chose.current) return;
    chose.current = true;
    setChooserOpen(true);
    setChoice({ ...WHOLE_BOOK, mode: book.sections.length > 1 ? "sections" : "range" });
  }, [book, wholeBlocked]);

  const scope: EditionScope | null | undefined = book ? scopeOf(choice, book.page_count) : null;
  const scopeKey = JSON.stringify(scope ?? null);
  // What the blocks under the chooser slide on: they slide when the choice changes (the page below only once the person has acted)
  const slideKey = `${chooserOpen ? "choose" : "before"}|${choice.mode}|${scope === undefined ? "-" : scopeKey}`;
  useFlip(lowerRef, touched ? slideKey : "idle");
  useEffect(() => {
    if (!needsPreflight || scope === undefined || scope === null) return;
    let live = true;
    const t = setTimeout(() => {
      const take = askPart();
      getPreflight(bookId, scope).then((p) => live && take() && setScoped({ key: scopeKey, estimate: p }));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsPreflight, scopeKey, bookId]);

  const preflight: Preflight | null | undefined = estimateFor(scope, scopeKey, whole, scoped);
  // May a new manga start (the estimate's `free`), and may the one that rests go on (the edition's `go_on`). A refused press comes before both.
  // Whose key draws a new manga. What the estimate says is what a press sends: both come from here.
  const mayChoose = mayUseOwnKey(me) && !!book?.can_make;
  const chosenKey = drawHere ?? (mayChoose ? drawWith() : "ours");
  const heard = preflight ?? scoped?.estimate ?? whole;
  const byOwn = newMangaBy({ may: mayChoose, choice: chosenKey, start: heard?.own_key }) === "own";
  const doorOfOwn = byOwn ? ownDoor({ key: relay.key, estimate: preflight !== undefined || heard !== undefined, refused: refused && isStart(refused.kind) ? refused : null }) : null;
  const ownBlock = typeof doorOfOwn === "object" ? doorOfOwn : null;
  const door = byOwn ? "open" : member ? freeDoor({ preflight, last: start, chosen: scope !== undefined, scopeKey, free, refused }) : "open";
  const startBlock = typeof door === "object" ? door : null;
  // `go_on` speaks of the first lane that the server names: of the own key, it says nothing about the free pages
  const lanes = edition?.go_on_lanes;
  const freeGoOn = lanes?.[0] === "own_key" ? null : edition?.go_on;
  const goBlock = member && edition && !active ? goOnBlock({ kind: edition.status === "awaiting_plan_review" ? "approve" : "again", goOn: freeGoOn, refused }) : null;
  const goRefused = refused && !isStart(refused.kind) ? refused : null;
  const ways = waysOn({ lanes: active ? null : lanes, lane: edition?.lane, stop: edition?.provider_stop ?? null, goOn: edition?.go_on, key: relay.key, refused: goRefused, oursBlocked: goBlock !== null });
  const ownWait = ways.own?.does === "wait" ? ways.own.why : null;
  // the estimate has no word about a start on the own key: such a refusal ends by itself
  const heardStart = useCallback((answer: Preflight["free"]) => setRefused((r) => (r && isStart(r.kind) ? refusalAfter(r, r.lane === "own_key" ? null : answer, Date.now()) : r)), []);
  // the choice on the page now, also an unfinished one: an answer about another choice says nothing about this one, which asks for itself
  const pick = scope === undefined ? "-" : scopeKey;
  const pickNow = useRef(pick);
  pickNow.current = pick;
  const askStart = async () => {
    const mine = epoch.current;
    const take = (scope ? askPart : askWhole)();
    const p = await getPreflight(bookId, scope ?? undefined);
    if (!p || epoch.current !== mine || pickNow.current !== pick || !take()) return;
    if (scope) setScoped({ key: scopeKey, estimate: p });
    else {
      setWhole(p);
      if (scope === undefined) setScoped(null); // an unfinished choice has no estimate: the answer of an earlier one must not speak for the person
    }
    heardStart(p.free);
  };
  usePoll(askStart, FREE_ASK_MS, needsPreflight && mayEnd(ownBlock ?? startBlock, now));
  usePoll(() => (edition ? loadEdition(edition.id) : undefined), FREE_ASK_MS, mayEnd(goBlock, now) || mayEnd(ownWait, now));
  // Another tab may have used pages up, and the site may have opened or closed making: a member who comes back to a page at rest gets the
  // numbers and the server's yes or no again. Not while a paid press is out or being checked: its own reads decide what the page shows.
  useComeBack(
    () => {
      if (sendingRef.current !== null || checkRef.current) return;
      askFree();
      if (edition) return loadEdition(edition.id).catch(askIfGone);
      // a part is chosen: the whole book's estimate is as old, and the person may choose it next
      if (scope) {
        const mine = epoch.current;
        const take = askWhole();
        void getPreflight(bookId).then((p) => p && epoch.current === mine && take() && setWhole(p));
      }
      return askStart();
    },
    member && !!book?.can_edit && !active && (needsPreflight || !!edition),
  );
  // the reason ended (another manga of theirs is done): the pages it used are gone
  const blockCode = (edition ? goBlock : startBlock)?.code ?? null;
  const lastBlock = useRef(blockCode);
  useEffect(() => {
    if (lastBlock.current && lastBlock.current !== blockCode && member) askFree();
    lastBlock.current = blockCode;
  }, [blockCode, member, askFree]);
  const usage = book && scope !== undefined ? usageOf(book, scope) : null;
  const overLimit = usage && limits ? !limitState(usage, limits).inside : false;
  const serverRefuses = preflight ? !preflight.within_limits : false;

  // ---- parts of the book (D39) ---------------------------------------------------
  // Asked again when the newest edition changes or finishes a page, so the list and Continue follow the run.
  const partsKey = edition ? `${edition.id}:${edition.status}:${edition.pages_accepted}` : "";
  useEffect(() => {
    if (!edition) {
      setParts(null);
      return;
    }
    let live = true;
    getBookParts(bookId)
      .then((p) => live && setParts(p))
      .catch(() => undefined)
      .finally(() => live && setPartsAnswered(true));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, partsKey]);
  const hasEdition = !!edition;
  useEffect(() => {
    if (!hasEdition || partsAnswered) return;
    const t = setTimeout(() => setPartsWaitedOut(true), PARTS_WAIT_MS);
    return () => clearTimeout(t);
  }, [hasEdition, partsAnswered]);
  // The page is drawn once, when the book, its editions and (with an edition) its parts are here; after that it stays drawn (a new run starting
  // asks for the parts again, and must not bring the skeleton back).
  const revealed = useRef(false);
  if (bookReady(book, editionsLoaded) && partsReady({ hasEdition, answered: partsAnswered, waitedOut: partsWaitedOut })) revealed.current = true;

  // ---- after the run ---------------------------------------------------------
  const terminalWithResult = (edition?.status === "complete" || edition?.status === "completed_with_failures") && !!book?.can_edit;
  const resultPreflight = resultEstimate(resultHeld, edition?.id);
  // (a free manga cost its maker nothing: there is no estimate to compare with)
  const ownRun = edition?.lane === "own_key";
  const resultWanted = terminalWithResult && !member && !ownRun && resultPreflight === undefined;
  useEffect(() => {
    if (!resultWanted || !edition) return;
    let live = true;
    getPreflight(bookId, edition.scope ?? null)
      .catch(() => null)
      .then((estimate) => live && setResultHeld({ editionId: edition.id, estimate }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultWanted, edition?.id, bookId]);

  const page1 = edition?.pages.find((p) => p.page_number === 1);
  useEffect(() => {
    if (!edition || page1?.status !== "accepted" || coverSvg) return;
    loadPage(edition.id, 1)
      .then((p) => p.svg && setCoverSvg(p.svg))
      .catch(() => undefined);
  }, [edition, page1?.status, coverSvg]);

  // "Continue from page N": the saved page, if it is a drawn page of this book. Read again when this tab is shown or
  // focused again, because the reader may have saved a newer page in another tab.
  const readable = edition?.pages.filter((p) => p.status === "accepted" || p.status === "failed").map((p) => p.page_number);
  const readableKey = readable?.join(",") ?? "";
  const editionTotal = edition ? edition.page_total || edition.pages.length : 0;
  useEffect(() => {
    if (!edition) return;
    const read = () => setLastRead(continuePage(readPosition(edition.id), editionTotal, readableKey ? readableKey.split(",").map(Number) : []));
    read();
    const onShow = () => {
      if (document.visibilityState === "visible") read();
    };
    window.addEventListener("focus", read);
    window.addEventListener("pageshow", read);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.removeEventListener("focus", read);
      window.removeEventListener("pageshow", read);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [edition?.id, editionTotal, readableKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // A run on the own key that this page finds at work (it was started in another tab, or its start had no clear answer) is drawn from this tab too.
  const { start: draw } = relay;
  const drawsNow = edition && ownRun && active && !stopping && relay.key.saved && book && bookView(book) === "maker" ? `${edition.id} ${edition.job_id}` : null;
  useEffect(() => {
    if (drawsNow) draw({ edition_id: drawsNow.split(" ")[0], book_id: bookId });
  }, [drawsNow, bookId, draw]);

  // ---- actions -----------------------------------------------------------------
  // Stop is not a paid button: it keeps this path. Only a Stop the server did not take is an error (and it keeps its own place). A Stop it took
  // shows at once, from the server's own answer: a run that is going says that it is stopping, and its poll brings the end; a plan that waited for
  // review, which nothing polls, takes its new state from the answer. The reload brings the rest, and nothing is lost when it fails.
  const stopThe = async (markStopped: boolean) => {
    if (!edition) return;
    const id = edition.id;
    const mine = epoch.current;
    const thisStop = ++stopCount.current;
    const counts = () => epoch.current === mine && stopCount.current === thisStop;
    setPending("cancel");
    setActionError(null);
    setRefusal(null);
    setStopError(null);
    try {
      const r = await stopRun({
        cancel: () => cancelEdition(id),
        accepted: (answer) => {
          if (!counts()) return;
          reads.current.fence();
          const told = stopAnswer(answer, id);
          if (markStopped || isActive(told?.status)) setLocalStop(true);
          if (!told) return;
          // the answer says where the edition stands, so a check that asks whether a drawing started has nothing left to find out
          changeCheck(null);
          setEdition((held) => afterStop(held, told));
        },
        reload: () => loadOnce(id, flowFor(null)),
      });
      if (r.kind === "failed") askIfGone(r.error);
      if (r.kind === "failed" && counts()) setStopError({ editionId: id, text: stopErrorText(r.error) });
    } finally {
      setPending((p) => (p === "cancel" ? null : p));
    }
  };

  /**
   * A paid request (Generate, Continue, Resume, Retry, Approve, Draw this page again). The words depend on the request only: after
   * the server accepted it nothing says it did not start, and after no answer the page looks for the run before it says anything
   * (startCheck.ts). The request is sent once, and only when the buttons are on: a second press of the same button, or any press while
   * the page finds out, sends nothing.
   */
  const paid = async (kind: PaidKind, who: WhoPays | undefined, send: () => Promise<{ edition: Edition }>, page?: number, choiceKey = scopeKey) => {
    if (sendingRef.current !== null || holdsPaidButtons(checkRef.current)) return;
    sendingRef.current = kind;
    setSending(kind);
    const mine = epoch.current;
    const before = beforeFor(kind, edition);
    // an earlier press's check stays until this press has an answer that settles it (a refusal does not)
    setActionError(null);
    setRefusal(null);
    setContinueRefusal(null);
    setRefused(null);
    // the run this press starts is another run than the one a failed Stop was about
    stopCount.current += 1;
    setStopError((e) => stopErrorAfter(e, { press: kind }));
    lastCountedLook.current = 0;
    if (kind === "continue") setContinuing(true);
    else setPending(kind);
    setGoingOn(who?.lane === "own_key" ? "own" : "ours");
    if (kind === "redraw" && page !== undefined) setRedrawing(page);
    const id = ++checkCount.current;
    try {
      // the code of a refusal is on the error itself; the start check knows its status and its words
      let refusedWith: FreeRefusal | null = null;
      let refusedBy: unknown = null;
      const sent = await startRun({
        ...flowFor(null),
        send: () =>
          sendWith(relay, who, send).catch((e: unknown) => {
            refusedBy = e;
            if (!siteOwner || who?.lane === "own_key") refusedWith = freeRefusal(e, kind, choiceKey, Date.now(), who?.lane);
            throw e;
          }),
      });
      if (epoch.current !== mine) return;
      let outcome: PressOutcome = sent;
      if (sent.kind === "refused") {
        askIfGone(refusedBy);
        // a 409 proves only that THIS press started nothing: read once, and draw a run that is going instead of calling the press a failure
        const settled = await settleRefusal(sent.status, before, { ...flowFor(null), list: editionsNow });
        if (epoch.current !== mine || settled.kind === "stale") return;
        outcome = settled.kind === "refusal" ? { ...sent, newerShown: settled.newerShown } : settled;
        // a refusal with a code says why this press started nothing: there is no run to look for, whether or not the read answered
        if (refusedWith && (settled.kind === "refusal" || settled.kind === "unsure")) {
          if (who?.lane !== "own_key") setProvenMember(true);
          setRefused(refusedWith);
          askFree();
          if (kind === "generate") void askStart();
          return;
        }
      }
      const after = afterStart(outcome, kind, before, id);
      // first the check: one that is over takes the refusals of earlier presses with it, and this press's own is set after it
      if (after.check !== undefined) changeCheck(after.check);
      if (after.refusal) {
        const { status, reason, newerShown } = after.refusal;
        const said = codedSentence(reason, refusedBy);
        if (kind === "generate") setRefusal(said ?? actionErrorText("generate", reason, status).replace(/^Generate did not start\.\s*/, ""));
        else if (kind === "continue") setContinueRefusal(said !== null && !newerShown ? said : continueRefusalText(status, reason, !!newerShown));
        else setActionError(said ?? actionErrorText(kind, reason, status, page));
      }
      // no answer: look at once, then at the page's own pace (usePoll above)
      if (after.check?.phase === "looking") void lookNow();
    } finally {
      if (epoch.current === mine) {
        sendingRef.current = null;
        setSending(null);
        setPending(null);
        setContinuing(false);
        setRedrawing(null);
      }
    }
  };

  const generate = () => {
    const body: GenerateBody = {};
    if (scope && "section_ids" in scope) body.section_ids = scope.section_ids;
    else if (scope) {
      body.pdf_page_from = scope.pdf_page_from;
      body.pdf_page_to = scope.pdf_page_to;
    }
    const review = readReviewPlan() ?? status?.plan_review_default;
    if (review !== undefined && review !== null) body.review_plan = review;
    const who = byOwn ? whoPays("own_key", heard?.own_key?.pair ?? PAIR) : mayChoose ? whoPays(ours) : undefined;
    Object.assign(body, who);
    return paid("generate", who, () => generateEdition(bookId, Object.keys(body).length ? body : undefined));
  };
  const continueWith = (continueFrom: string, sectionIds: string[], pair: string | null = null) => {
    const review = readReviewPlan() ?? status?.plan_review_default;
    const who = pair ? whoPays("own_key", pair) : mayChoose ? whoPays(ours) : undefined;
    return paid("continue", who, () => continueEdition(bookId, { ...continueBody(continueFrom, sectionIds, review), ...who }), undefined, sectionIds.join(","));
  };
  /** A press that goes on with the manga of the page. On PanelSummary's key it says so only where the other key was possible: nothing said means the key it had. */
  const goOnBy = (on: "own" | "ours") => (on === "own" ? whoPays("own_key", edition?.pair ?? PAIR) : lanes?.includes("own_key") || ownRun ? whoPays(ours) : undefined);
  const stop = () => stopThe(true);
  const resume = (kind: "resume" | "retry", on: "own" | "ours" = "ours") => (edition ? paid(kind, goOnBy(on), () => resumeEdition(edition.id, goOnBy(on))) : undefined);
  const approve = (on: "own" | "ours" = "ours") => (edition ? paid("approve", goOnBy(on), () => approvePlan(edition.id, goOnBy(on))) : undefined);
  const redrawOn = oneWay(ways);
  const redraw = (n: number) => (edition ? paid("redraw", goOnBy(redrawOn === "own" ? "own" : "ours"), () => redrawPage(edition.id, n, goOnBy(redrawOn === "own" ? "own" : "ours")), n) : undefined);
  const stopFromReview = () => stopThe(false);

  const sectionTitles = useMemo(() => Object.fromEntries((book?.sections ?? []).map((s) => [s.id, s.title])), [book?.sections]);

  // ---- whole-page states -------------------------------------------------------------
  if ((loadError && !book) || (gone && !removing) || gate === "stalled") {
    const failure: NonNullable<LoadError> = loadError ?? { kind: "error", offline: false };
    if (failure.kind === "notfound") {
      return <BookNotFound />;
    }
    return (
      <main id="main" className={styles.main}>
        <div>
          <TextLink href="/shelf" kind="back">{shelfLabel(signedIn)}</TextLink>
        </div>
        <div className={styles.loadError}>
          <Notice tone="needs" role="alert" title="The book could not be loaded.">
            {failure.offline ? bookOfflineLine(hints) : bookLoadErrorLine(hints)}
          </Notice>
          <div className={styles.actions}>
            <Button variant="primary" size="md" onClick={() => { setLoadError(null); setStalled(false); setEditionsFailed(false); loadBook(); loadEdition().catch(() => setEditionsFailed(true)); }}>
              Try again
            </Button>
          </div>
        </div>
      </main>
    );
  }
  // Nothing of the top is drawn before both answers are here: the skeleton, then the whole top in one step.
  if (!book || !revealed.current) return <BookSkeleton />;

  // ---- who is looking ------------------------------------------------------------------------------------------
  // Only the maker has the making controls. A reader gets the reader's page, and a person who may edit but not make (the site
  // owner on a member's book) that page plus Keep private.
  const kind = bookView(book);
  const pagesAtWork = edition?.lane === "free" && edition.status === "drawing" && !inLine(edition);
  const removeBook = <RemoveBook book={book} editionId={edition?.id} pagesAtWork={pagesAtWork} onOpen={setRemoving} reload={loadBook} />;
  // the book is not read again when page 1 of the run on this page is drawn, but from then on others see it
  const undrawn = !!book.undrawn && !edition?.pages.some((p) => p.page_number === 1 && p.status === "accepted");
  const chosen = (visibility: "public" | "private") => {
    choices.current += 1;
    setBook((b) => (b ? { ...b, visibility, hasLink: visibility !== "private" && b.hasLink } : b)); // the switch ends a secret link
    void loadBook(); // the site owner may have hidden it since: then there is no switch any more
  };
  const seen = { ...book, undrawn, turning };
  const keepPrivate = book.hidden ? <HiddenNote book={book} /> : <KeepPrivate book={seen} onChanged={chosen} onTurning={setTurning} onGone={loadBook} />;
  if (kind !== "maker") {
    // a run that waits or is being drawn may be stopped by its maker and by the site owner
    const waits = book.can_edit ? { onStop: stop, stopping, stopError: stopErrorFor(stopError, edition) } : {};
    return <VisitorBook {...waits} bookId={bookId} book={seen} edition={edition} coverSvg={coverSvg} lastRead={lastRead} parts={parts} keepPrivate={kind === "owner-no-make" ? keepPrivate : undefined} onShare={loadBook} removeBook={removeBook} />;
  }

  // ---- derived ---------------------------------------------------------------------
  const acceptedCount = edition?.pages.filter((p) => p.status === "accepted").length ?? 0;
  const canRead = !!edition && (page1?.status === "accepted" || (!isActive(edition.status) && acceptedCount > 0));
  const readHref = edition ? `/books/${bookId}/read?edition=${edition.id}&page=${lastRead ?? 1}` : "#";
  const { label: readLabel, hint: readHint } = readButton(lastRead);
  const awaiting = edition?.status === "awaiting_plan_review";
  const unreadable = book.status === "failed";
  const reading = book.status === "uploaded" || book.status === "parsing";
  const showEstimate = book.status === "parsed" && editionsLoaded && !edition;
  const choiceIncomplete = scope === undefined;
  const offReason = generateOffReason({
    bookStatus: book.status,
    blocked: wholeBlocked && scope === null,
    choiceIncomplete,
    overLimit: !!overLimit || (scope !== null && serverRefuses),
  });
  const generateOff = offReason !== null;
  // While a paid request is out, or the page finds out whether a drawing started, every paid button is off; the words of a check show where the press's words show.
  const held = holdsPaidButtons(check, sending);
  const checkNote = startNote(check, sending);
  // While a check holds the page its words show in the place of the press's words, so the buttons that went off always have their note to point at
  const showRefusals = refusalsShown(check);
  const shownRefusal = showRefusals ? refusal : null;
  // Continue's refusal shows in its own card, or with the run's errors when that card is not on the page (the newer part has nothing left to continue with)
  const showContinue = !!edition && !awaiting && !active && !!parts?.can_continue;
  const shownActionError = showRefusals ? (actionError ?? (showContinue ? null : continueRefusal)) : null;
  const shownContinueRefusal = showRefusals && showContinue ? continueRefusal : null;
  const shownStopError = stopErrorFor(stopError, edition);
  const refusalOnScreen = refused !== null || shownRefusal !== null || shownActionError !== null || shownContinueRefusal !== null;
  const noteFor = (...kinds: CheckKind[]) => (check && kinds.includes(check.kind) ? checkNote : null);

  const pageConcurrency = status?.limits.page_concurrency ?? null;
  const page1Ready = page1?.status === "accepted";

  // ---- which state the page shows (design B, book-page.md section 6) ----------------------------------------
  // The PDF is still being read: bookPageState has no such state, so it is not asked (carried note 1).
  // The page-1 moment: page 1 was drawn while this page was open (as the animated band was before).
  const firstPageJustArrived = initialReady.current === false && page1Ready;
  // OUT OF INK!: no page is left, or the day's shared budget is used. A person who chooses a part keeps the chooser for the budget: a smaller part may fit.
  const ink = startBlock?.code === "FREE_PAGES_OUT" || (startBlock?.code === "FREE_DAY_BUDGET" && !chooserOpen && !wholeBlocked);
  const freeView = (block: FreeView["block"]): FreeView => ({ state: free, block, now, said: block !== null && refused?.block === block, ownKey: mayUseOwnKey(me) });
  const startView = member ? freeView(startBlock) : null;
  const goView = member ? freeView(goBlock) : null;
  // for a member with no free page left there is nothing to go back to
  const instead = member && free?.left === 0 ? null : { label: WITH_OURS[siteOwner ? "owner" : "free"].draw, onPress: () => setDrawHere("ours") };
  const ownBefore: OwnBefore | null = doorOfOwn ? { start: heard?.own_key, door: doorOfOwn, instead, said: ownBlock !== null } : null;
  const ownerChoice = siteOwner && mayChoose;
  const ownView: OwnRunView | null = ownRun
    ? { at: !active || stopping ? null : drawsFrom(relay, edition!.id), calls: Math.max(edition?.own_key_calls ?? 0, active && relay.run?.edition_id === edition?.id ? relay.calls : 0) }
    : null;
  // the next part: on the own key when the person chose it, and always after a part that was drawn on it
  const ownNext = parts?.needs_own_key || (mayChoose && chosenKey === "own") ? { key: relay.key, refused: refused?.lane === "own_key" && isStart(refused.kind) ? refused : null, instead } : null;
  const pageState: HeroState = reading
    ? "reading"
    : unreadable
      ? "unreadable"
      : bookPageState(book, edition, { choosing: chooserOpen, firstPageJustArrived, ink });
  const runState: RunState | null =
    edition && !awaiting && (pageState === "queued" || pageState === "drawing" || pageState === "ready1" || pageState === "stopped" || pageState === "partial" || pageState === "finished" || pageState === "run-failed")
      ? pageState
      : null;

  // The phone bar (phoneBar, tested in phoneBar.test.ts): what it holds in each state, and where the ONE Generate button is.
  const bar = phoneBar({ narrow, state: pageState, hasEdition: !!edition, awaiting, active, canRead });
  const generateInBar = bar.generate === "bar";
  // in the phone bar the live total right above Generate already says why it is off ("No section chosen", "500 words over
  // the limit."), so the button points at it instead of adding a line under itself (the bar stays about 150 px tall)
  const reasonInTotals = generateInBar && !!limits && (choiceIncomplete || !!overLimit);

  const generateButton = (
    <PaidButton
      key={byOwn ? "gen:own" : "gen"} // in the phone bar nothing else changes with the payer: a new button has a new guard
      again={PAID_AGAIN.generate}
      variant="primary"
      size="lg"
      className={styles.cta}
      iconStart={<PencilIcon size={22} />}
      fullWidth={narrow}
      loading={pending === "generate"}
      accessibleName={pending === "generate" ? "Generate manga: starting" : undefined}
      disabled={generateOff || held}
      why={generateOff && !reasonInTotals ? offReason : undefined}
      aria-describedby={generateOff && reasonInTotals ? "choice-total" : held && noteFor("generate", "found") ? START_NOTE_ID : undefined}
      onClick={generate}
    >
      {pending === "generate" ? "Starting" : "Generate manga"}
    </PaidButton>
  );

  // While nobody has said yet whose page this is (also when the app's question failed and the estimate is on its way), the button's place is held:
  // a member may have no button at all.
  const whoseUnknown = memberKnown === null && whole === undefined && (me.status === "loading" || needsPreflight);
  const heldButton = <span className={styles.ctaHold} aria-hidden="true" data-reserve="generate" />;
  const noPages = member && free?.left === 0;
  const generateHere = whoseUnknown ? heldButton : generateButton;
  // a phone that is choosing: the bar has the button, its place, or the short reason in a box of its height
  const barReason = blockRow(ownBlock ?? startBlock, free?.limit, now) ?? (doorOfOwn === "no-key" ? OWN_KEY.noKey : null);
  const generateInTheBar = barReason ? <BarReason size="lg">{barReason}</BarReason> : door === "wait" || doorOfOwn === "wait" ? heldButton : generateHere;

  const openChooser = () => {
    chose.current = true;
    setTouched(true);
    setChooserOpen(true);
    setChoice({ ...WHOLE_BOOK, mode: book.sections.length > 1 ? "sections" : "range" });
  };

  // ---- the body of the state ---------------------------------------------------------------------------------
  let body: ReactNode = null;
  if (pageState === "reading") {
    body = (
      <>
        <div className={styles.panel}>
          <h2 className={styles.headline}>Reading the PDF</h2>
          <StepList
            className={styles.steps}
            steps={[
              { label: "Uploaded" },
              { label: "Read the text and find the sections", detail: book.status === "parsing" ? "This can take a minute for a long book." : undefined },
              { label: "Open the book" },
            ]}
            current={1}
          />
          <p className={styles.note}>{noPages ? "This page updates itself." : "The estimate and Generate are ready when the PDF is read. This page updates itself."}</p>
        </div>
        {bar.generate === "body" && !noPages ? <div className={styles.actions}>{generateButton}</div> : null}
      </>
    );
  } else if (pageState === "unreadable") {
    body = <UnreadableCard book={book} />;
  } else if (pageState === "ink" && startBlock && startView) {
    body = (
      <>
        <OutOfInk block={startBlock} view={startView} narrow={narrow} />
        {mayChoose ? (
          <div className={styles.actions}>
            {/* a key that was seen to work draws this manga too: its estimate comes first */}
            {relay.key.saved && relay.key.tested_at ? (
              <Button variant="primary" size="lg" iconStart={<KeyIcon size={22} />} onClick={() => setDrawHere("own")}>
                {OWN_KEY.drawOwn}
              </Button>
            ) : (
              <AddKeyButton />
            )}
          </div>
        ) : null}
        {keepPrivate}
      </>
    );
  } else if (showEstimate) {
    body = (
      <EstimateCard
        book={book}
        preflight={preflight}
        scope={scope}
        limits={limits}
        wholeBlocked={wholeBlocked && scope === null}
        chooserOpen={chooserOpen}
        mode={choice.mode}
        slideKey={slideKey}
        refusal={shownRefusal}
        note={noteFor("generate", "found")}
        keepPrivate={keepPrivate}
        button={bar.generate === "body" ? generateHere : null}
        free={startView ? { ...startView, door } : null}
        own={ownBefore}
        ownerChoice={ownerChoice}
        chooser={chooserOpen ? <ChooseSections book={book} choice={choice} onChange={(c) => { setTouched(true); setChoice(c); }} wholeBlocked={wholeBlocked} /> : null}
        // a phone: the live total sits in the bottom bar above Generate (2b phone), not in the body
        totals={chooserOpen && !narrow ? <ChoiceTotals book={book} choice={choice} limits={limits} /> : null}
        toggle={
          chooserOpen ? null : (
            <Button variant="quiet" size="sm" className={styles.chooseToggle} onClick={openChooser}>
              Draw only part of the book
            </Button>
          )
        }
      />
    );
  } else if (edition && awaiting) {
    body = <PlanReview book={book} edition={edition} pending={pending} actionError={shownActionError} stopError={shownStopError} held={held} note={noteFor("approve")} narrow={narrow} onApprove={approve} onStop={stopFromReview} free={goView} ways={ways} />;
  } else if (edition && runState) {
    body = (
      <RunPanel
        bookId={bookId}
        book={seen}
        edition={edition}
        state={runState}
        now={now}
        stopping={stopping}
        pending={pending}
        readHref={readHref}
        readLabel={readLabel}
        lastRead={lastRead}
        readHint={readHint}
        canRead={canRead}
        narrow={narrow}
        resultPreflight={resultPreflight ?? null}
        resultPending={resultWanted}
        actionError={shownActionError}
        stopError={shownStopError}
        held={held}
        note={noteFor("resume", "retry", "redraw")}
        pageConcurrency={pageConcurrency}
        onStop={stop}
        onResume={(on) => resume("resume", on)}
        onRetry={(on) => resume("retry", on)}
        goingOn={goingOn}
        free={goView}
        own={ownView}
        ways={ways}
        keepPrivate={keepPrivate}
        onShare={loadBook}
      />
    );
  }

  const barReadLabel =
    lastRead !== null && lastRead > 1
      ? readLabel
      : pageState === "ready1"
        ? "Read it now"
        : active
          ? "Read the drawn pages"
          : pageState === "stopped"
            ? acceptedCount === 1
              ? "Read the drawn page"
              : `Read the ${acceptedCount} drawn pages`
            : readLabel;

  // The page's one polite live region. It is there from the first paint and only its text changes, so a change (page 1
  // is ready, the plan is ready, the run stopped) is announced once. The headings and the phone bar's line are not live.
  const liveLine =
    pageState === "reading"
      ? "Reading the PDF"
      : edition && awaiting
        ? runLiveLine("review", edition, stopping)
        : edition && runState
          ? runLiveLine(runState, edition, stopping, ownRun ? null : goView)
          : pageState === "ink" && startBlock && !startView?.said // a refused press is read out by its own box
            ? `${OUT_OF_INK_SAID} ${blockRow(startBlock, free?.limit, now)}`
            : "";
  // The Pages section is for drawn pages (frames: drawing, ready1, partial, finished; kept in stopped, which has pages to
  // read). The plan review lists its pages in the plan; a run that failed before any page has none.
  const showPages = !!edition && pageState !== "unreadable" && pageState !== "review" && !(pageState === "run-failed" && edition.pages.length === 0);

  return (
    <main id="main" className={styles.main} data-state={pageState}>
      {/* the words of a check have a standing region of their own (their boxes are not live), so they are read out once and not run together with the run's line */}
      <StatusRegions run={liveLine} note={saidByCheck(checkNote, refusalOnScreen)} />
      <BookHero book={book} edition={edition} state={pageState} coverSvg={coverSvg} madeBy={heroMadeBy(book)}>
        {body}
        {/* Keep private sits where the frames put it: under Generate (before, choose: EstimateCard) and right after the read button, before the run summary (finished: RunPanel). In every other state it is last, after all that the state shows (partial: the retry estimate), so that no button makes way for it. */}
        {showEstimate || pageState === "finished" ? null : keepPrivate}
        {edition && !awaiting && parts && showParts(parts.parts) ? <PartsList bookId={bookId} parts={parts} /> : null}
        {showContinue && parts ? (
          <ContinueNext bookId={bookId} parts={parts} pending={continuing} refusal={shownContinueRefusal} held={held} note={noteFor("continue")} narrow={narrow} onContinue={continueWith} own={ownNext} ownerChoice={ownerChoice} free={goView ? { ...goView, refused, shown: runState !== "finished" || goView.said ? goBlock : null, onStart: heardStart } : null} />
        ) : null}
        {!edition && shownActionError ? (
          <Notice tone="needs" role="alert">
            {shownActionError}
          </Notice>
        ) : null}
      </BookHero>

      {edition && showPages ? (
        <PagesGrid
          bookId={bookId}
          edition={edition}
          state={pageState === "reading" ? "drawing" : pageState}
          sectionTitles={sectionTitles}
          canRedraw={!active && !awaiting}
          redrawing={redrawing}
          onRedraw={redraw}
          held={held}
          free={goView}
          redrawOn={redrawOn}
        />
      ) : null}

      <div className={styles.lower} ref={lowerRef}>
        <Contents bookId={bookId} book={book} edition={edition} parts={parts} canSeeSource={book.can_see_source} />
        {edition && !active && !awaiting && edition.pages_accepted + edition.pages_failed > 0 ? <About edition={edition} /> : null}
      </div>
      {removeBook}

      {bar.show && bar.kind !== "none" ? (
        <BottomBar narrowOnly={false}>
          <div className={styles.bar} data-bar="true">
            <PhoneBarContent
              kind={bar.kind}
              book={book}
              edition={edition}
              choice={choice}
              limits={limits}
              generateButton={generateInTheBar}
              free={edition && !awaiting && ownRun ? null : goView}
              ways={ways}
              pending={pending}
              held={held}
              heldLine={startBarLine(check, sending, barResultUp({ kind: bar.kind, armed: resultArmed, sending, refusal: refusal !== null || actionError !== null, generateOff }))}
              onApprove={approve}
              runState={runState}
              readHref={readHref}
              readLabel={barReadLabel}
              stopping={stopping}
              onStop={stop}
            />
          </div>
        </BottomBar>
      ) : null}
    </main>
  );
}
