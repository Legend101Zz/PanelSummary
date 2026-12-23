"use client";

import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ApiError, askPdfPage, getBook, getPdfInfo, pdfPageUrl, type PdfInfo } from "@/lib/api";
import { Button, IconButton, Notice, NumberField, Skeleton, TextLink, ChevronLeftIcon, ChevronRightIcon } from "@/components/ui";
import { NotFoundScreen } from "@/components/shelf/NotFoundScreen";
import { useOperatorHints } from "@/lib/operator";
import { NOT_HERE, pdfViewerTitle } from "@/lib/words";
import { sourceAccess, type SourceAccess } from "./access";
import { PageFailed, pageProblem, type PageProblem } from "./PageFailed";
import { afterRest } from "./resting";
import styles from "./source.module.css";

export default function SourcePage() {
  return (
    <Suspense fallback={null}>
      <SourceViewer />
    </Suspense>
  );
}

type Load = { page: number; retry: number; state: "loading" | "loaded" | "failed" };
type InfoError = "missing" | "failed";

function SourceViewer() {
  const { id: bookId } = useParams<{ id: string }>();
  const params = useSearchParams();
  const urlPage = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  const fromParam = params.get("from");
  // only ever return to one of our own reader pages
  const from = fromParam && /^\/books\/[0-9a-f]{24}\/read(\?|$)/.test(fromParam) ? fromParam : null;

  const hints = useOperatorHints();
  // Who may look at the source: asked first. A person who may not gets the 404 screen, and no PDF page is asked for.
  const [access, setAccess] = useState<SourceAccess>("checking");
  const [info, setInfo] = useState<PdfInfo | null>(null);
  const [infoError, setInfoError] = useState<InfoError | null>(null);
  const [infoTry, setInfoTry] = useState(0);
  const [page, setPage] = useState(urlPage);
  const [retry, setRetry] = useState(0);
  const [load, setLoad] = useState<Load>({ page: urlPage, retry: 0, state: "loading" });
  const [typed, setTyped] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // The page whose pictures are asked for: `page` once it rests (a held key runs through many). The number follows at once.
  const [asked, setAsked] = useState(urlPage);
  const rest = useRef<ReturnType<typeof afterRest> | null>(null);
  rest.current ??= afterRest(setAsked);
  useEffect(() => () => rest.current!.stop(), []);
  useEffect(() => rest.current!.change(page), [page]);
  const rested = asked === page;
  // why the failed picture failed, as the server says it when asked once; kept with the page and try it is about
  const [why, setWhy] = useState<{ page: number; retry: number; problem: PageProblem } | null>(null);

  // The server renders the <img>, so the browser can finish loading it before React attaches onLoad. Read its state when the page changes.
  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete) setLoad({ page, retry, state: el.naturalWidth > 0 ? "loaded" : "failed" });
  }, [page, retry, rested]);

  useEffect(() => {
    let live = true;
    getBook(bookId)
      .then((b) => live && setAccess(sourceAccess(b, null)))
      .catch((e) => live && setAccess(sourceAccess(null, e)));
    return () => {
      live = false;
    };
  }, [bookId]);

  const allowed = access === "yes";

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    setInfoError(null);
    getPdfInfo(bookId)
      .then((i) => live && setInfo(i))
      .catch((e) => live && setInfoError(e instanceof ApiError && e.status === 404 ? "missing" : "failed"));
    return () => {
      live = false;
    };
  }, [bookId, infoTry, allowed]);

  useEffect(() => {
    const onPop = () => setPage(Math.max(1, Math.floor(Number(new URL(window.location.href).searchParams.get("page"))) || 1));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const failed = rested && load.state === "failed" && load.page === page && load.retry === retry;
  useEffect(() => {
    if (!failed) return;
    let live = true;
    const say = (problem: PageProblem) => live && setWhy({ page, retry, problem });
    askPdfPage(bookId, page).then(
      () => say(null),
      (e) => say(pageProblem(e)),
    );
    return () => {
      live = false;
    };
  }, [bookId, page, retry, failed]);

  const total = info?.total_pages ?? 0;
  useEffect(() => {
    if (total && page > total) setPage(total);
  }, [total, page]);

  useEffect(() => {
    if (!allowed) return;
    const url = new URL(window.location.href);
    url.searchParams.set("page", String(page));
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
    document.title = `${info ? pdfViewerTitle(info.title, page) : "Source"} | PanelSummary`;
  }, [page, info, allowed]);

  // the two neighbours, so that the next press shows at once
  useEffect(() => {
    if (!allowed) return;
    for (const n of [asked + 1, asked - 1]) {
      if (n >= 1 && (!total || n <= total)) new Image().src = pdfPageUrl(bookId, n);
    }
  }, [asked, bookId, total, allowed]);

  const go = useCallback(
    (n: number) => {
      setTyped(null);
      setPage((p) => (n < 1 || (total && n > total) ? p : n));
    },
    [total],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      if ((e.target as HTMLElement | null)?.tagName === "INPUT") return;
      if (e.key === "ArrowRight" || e.key === "PageDown") go(page + 1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") go(page - 1);
      else if (e.key === "Home") go(1);
      else if (e.key === "End" && total) go(total);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, page, total]);

  const back = from ?? `/books/${bookId}`;
  const backName = from ? "Back to the manga" : info?.title ? `Back to ${info.title}` : "Back to the book";
  const answered = why && why.page === page && why.retry === retry ? why : null;
  // a failed picture stays "loading" until the server has said why, so that no button shows and then goes
  const pageState = !rested ? "loading" : failed ? (answered ? "failed" : "loading") : load.page === page && load.retry === retry ? load.state : "loading";
  const typedNumber = typed === null ? null : Math.floor(Number(typed));
  const outOfRange = typed !== null && total > 0 && (!Number.isFinite(typedNumber) || typedNumber! < 1 || typedNumber! > total);
  const unavailable = infoError !== null;

  // not for this person (or not there): the same page as any other that is not here, and nothing of the PDF is asked for
  if (access === "no") return <NotFoundScreen />;
  if (access === "checking") return <div className={`app-reading-room ${styles.viewer}`} aria-busy="true" />;

  return (
    <div className={`app-reading-room ${styles.viewer}`}>
      <header className={styles.topbar}>
        <TextLink href={back} kind="back" aria-label={backName} className={styles.back}>
          <span className={styles.long} aria-hidden="true">
            {backName}
          </span>
          <span className={styles.short} aria-hidden="true">
            {from ? "Back to the manga" : "Back to the book"}
          </span>
        </TextLink>
        <p className={styles.counter}>
          {total ? (
            <>
              PDF page {page} <span className={styles.of}>of {total}</span>
            </>
          ) : (
            " "
          )}
        </p>
        <span />
      </header>

      <main id="main" className={styles.stage}>
        {infoError === "missing" ? (
          <div className={styles.state}>
            <Notice tone="needs" role="alert" title="This book's PDF is not available.">
              {NOT_HERE.pdfGone}
            </Notice>
            <TextLink href={back}>{from ? "Back to the manga" : "Back to the book"}</TextLink>
          </div>
        ) : infoError === "failed" ? (
          <div className={styles.state}>
            <Notice tone="needs" role="alert" title="The PDF could not be loaded.">
              {hints ? "Check that the PanelSummary server is running, then try again." : "Try again in a minute."}
            </Notice>
            <div className={styles.actions}>
              <Button variant="primary" size="md" onClick={() => setInfoTry((n) => n + 1)}>
                Try again
              </Button>
              <TextLink href={back}>{from ? "Back to the manga" : "Back to the book"}</TextLink>
            </div>
          </div>
        ) : (
          <figure className={styles.figure}>
            {pageState === "loading" ? (
              <div className={styles.loading} role="status">
                <Skeleton shape="block" width="100%" height="100%" />
                <span className={styles.loadingText}>Loading PDF page {page}</span>
              </div>
            ) : null}
            {pageState === "failed" ? (
              <PageFailed problem={answered?.problem ?? null} onRetry={() => setRetry((n) => n + 1)} back={back} backLabel={from ? "Back to the manga" : "Back to the book"} />
            ) : !rested ? null : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                ref={imgRef}
                key={`${page}-${retry}`}
                src={retry ? `${pdfPageUrl(bookId, page)}&retry=${retry}` : pdfPageUrl(bookId, page)}
                alt={`Page ${page} of the source PDF${info ? `, ${info.title}` : ""}`}
                className={styles.pdf}
                style={pageState === "loaded" ? undefined : { display: "none" }}
                onLoad={() => setLoad({ page, retry, state: "loaded" })}
                onError={() => setLoad({ page, retry, state: "failed" })}
              />
            )}
          </figure>
        )}
      </main>

      <footer className={styles.bottombar}>
        {unavailable || !total ? null : (
          <>
            {outOfRange ? (
              <p className={styles.range} role="status">
                Choose a PDF page from 1 to {total}.
              </p>
            ) : null}
            <IconButton label="Previous PDF page" icon={<ChevronLeftIcon size={20} />} onClick={() => go(page - 1)} disabled={page <= 1} />
            <NumberField
              className={styles.jump}
              label="Go to PDF page"
              min={1}
              max={total}
              value={typed ?? String(page)}
              invalid={outOfRange}
              suffix={`of ${total}`}
              onChange={(e) => {
                setTyped(e.target.value);
                const n = Math.floor(Number(e.target.value));
                if (e.target.value !== "" && Number.isFinite(n) && n >= 1 && n <= total) setPage(n);
              }}
              onBlur={() => setTyped(null)}
            />
            <IconButton label="Next PDF page" icon={<ChevronRightIcon size={20} />} onClick={() => go(page + 1)} disabled={page >= total} />
            <span className={styles.keys}>Keys: Left and Right, Page Up and Page Down, Home and End</span>
          </>
        )}
      </footer>
    </div>
  );
}
