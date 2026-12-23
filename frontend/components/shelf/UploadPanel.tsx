"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref, type RefObject } from "react";
import { ArrowRightIcon, Burst, Button, CloseIcon, DropZone, DropZoneError, DropZoneRoom, FileIcon, Meter, Notice, PageFrame, PersonIcon, RetryIcon, Sfx, StepList, cx, formatPercent } from "@/components/ui";
import { CoverSvg, useFirstPage } from "@/components/CoverArt";
import { listBooks, type LibraryBook } from "@/lib/api";
import { useNow } from "@/lib/hooks";
import { useSignIn } from "@/components/account/SignInProvider";
import { ALREADY_ON_SHELF, READING_NOTE, READING_STEP_NEXT, READING_STEP_NOW, READING_STEP_WAITING, SIGN_IN, UPLOAD_MAY_BE_THERE, UPLOAD_SLOW_TEXT, fileSizeText, limitsSentence, plural, uploadProblem, uploadSentText, type LimitValues } from "@/lib/words";
import { authorLine } from "./spine";
import type { UploadFlow } from "./useUploadFlow";
import styles from "./add.module.css";

/**
 * The page always holds exactly one file input (a test hook). While a file is being handled it is off, and it is out of
 * the way of a keyboard: the zone has no "Choose a PDF" then.
 */
function SpareInput() {
  return <input className={styles.sr} type="file" accept="application/pdf,.pdf" disabled tabIndex={-1} aria-hidden="true" />;
}

/** The words the page's one polite live region says for a phase. The region is always in the page, so a change in it is announced; the percent never is. */
function announcement(phase: UploadFlow["phase"]): string {
  if (phase.kind === "uploading") return `Uploading ${phase.file.name}`;
  if (phase.kind === "reading") return `Reading your PDF. ${!phase.job || phase.job.status === "queued" ? READING_STEP_WAITING : READING_STEP_NOW}`;
  if (phase.kind === "done") return phase.already ? ALREADY_ON_SHELF : `${phase.summary} Opening the book.`;
  return "";
}

/**
 * Keeps a keyboard user's place when the zone changes under them (a file chosen, Cancel, an error). Only when focus was inside
 * the panel before the change: focus goes to the orange main action, or to the one control of a busy zone. Never from elsewhere.
 */
function useKeepFocus(box: RefObject<HTMLDivElement | null>, key: string) {
  const inside = useRef(false);
  const first = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onIn = () => {
      inside.current = true;
    };
    const onOut = (e: FocusEvent) => {
      if (e.relatedTarget instanceof Node) {
        inside.current = el.contains(e.relatedTarget);
        return;
      }
      // focus went nowhere: the person clicked away (the element is still here), or the zone changed and removed it, or the
      // window lost focus (the native file dialog opened from "Choose a PDF"): then the mark stays, so the change that the
      // chosen file brings still finds the keyboard user's place
      const lost = e.target as Node;
      setTimeout(() => {
        if (lost.isConnected && document.hasFocus()) inside.current = false;
      }, 0);
    };
    el.addEventListener("focusin", onIn);
    el.addEventListener("focusout", onOut);
    return () => {
      el.removeEventListener("focusin", onIn);
      el.removeEventListener("focusout", onOut);
    };
  }, [box]);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const el = box.current;
    if (!el || !inside.current || el.contains(document.activeElement)) return;
    const main = el.querySelector<HTMLElement>("[data-main-action]");
    const target = main?.matches("label") ? main.querySelector<HTMLElement>("input:not(:disabled)") : (main ?? el.querySelector<HTMLElement>("[data-focus-first]"));
    target?.focus();
  }, [box, key]);
}

/**
 * A held key must not act twice. Focus moves onto a new control (Cancel, Try again, Open the book, Choose another PDF) the
 * moment a file is chosen or an upload ends, often while the Enter that chose the file is still down; its key repeats would
 * then press the new control (cancel the upload, send it again, open the book, reopen the chooser). A repeated Enter or Space
 * keydown inside the panel is stopped (preventDefault stops the click a button, a link or a file input makes from it). A
 * fresh press works as always.
 */
function ignoreHeldKey(e: KeyboardEvent<HTMLDivElement>) {
  if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
}

/** What the offline band adds when the answer to an upload was lost: the PDF may be there. */
export const lostUpload = (phase: UploadFlow["phase"]): string | undefined => (phase.kind === "error" && phase.offline && phase.about === "unsure" ? UPLOAD_MAY_BE_THERE : undefined);

/** The main action that stands before the chooser in the zone's error: another try, or the way back in. Without one the chooser is the main action. */
function ErrorAction({ flow }: { flow: UploadFlow }) {
  const signIn = useSignIn();
  if (flow.phase.kind !== "error") return null;
  if (flow.phase.about === "signed-out" || flow.phase.about === "stranger") {
    return (
      <Button variant="primary" size="lg" iconStart={<PersonIcon size={22} />} onClick={(e) => signIn.open(e.currentTarget)} data-main-action="">
        {SIGN_IN.railButton}
      </Button>
    );
  }
  return (
    <Button variant="primary" size="lg" iconStart={<RetryIcon size={22} />} onClick={flow.again} data-main-action="">
      Try again
    </Button>
  );
}

/** The zone while nothing runs (idle, and an error). While a file goes up or is read, it is the busy zone; a book that is already there has its own. */
export function UploadPanel({ flow, limits, limitsLine = true, className, sentence }: { flow: UploadFlow; limits?: LimitValues; /** The limits in one sentence under the zone. Add a book has its own "What works" panel and turns it off. */ limitsLine?: boolean; /** In place of the zone's title (DropZone). */ sentence?: string; className?: string }) {
  const { phase } = flow;
  const box = useRef<HTMLDivElement>(null);
  useKeepFocus(box, phase.kind + (phase.kind === "error" ? `${phase.about ?? ""}${phase.message}` : ""));
  const idleOrError = phase.kind === "idle" || phase.kind === "error";
  const problem = phase.kind === "error" && !phase.offline ? uploadProblem({ fileName: phase.file?.name, message: phase.message, next: phase.next, failed: phase.failed, about: phase.about }) : null;
  const action = problem && phase.kind === "error" && (phase.retry || phase.about === "signed-out" || phase.about === "stranger");
  return (
    <div className={styles.zoneWrap} ref={box} onKeyDownCapture={ignoreHeldKey}>
      {/* one polite live region for the busy zones, mounted before its words change */}
      <p className={styles.sr} role="status">
        {announcement(phase)}
      </p>
      {idleOrError ? (
        <>
          <DropZone
            className={className}
            sentence={sentence}
            // a refusal that is not about this PDF asks for no other one: the chooser keeps its own words
            buttonLabel={problem && !(phase.kind === "error" && phase.notThisPdf) ? "Choose another PDF" : undefined}
            onFile={(file) => flow.start(file)}
            // the offline sentence is shown once, by the OfflineGate banner of the screen
            error={problem ? <DropZoneError title={problem.title} what={problem.what} todo={problem.todo} /> : undefined}
            errorActions={action ? <ErrorAction flow={flow} /> : undefined}
          />
          {limitsLine ? <p className={styles.limitsLine}>{limitsSentence(limits)}</p> : null}
        </>
      ) : phase.kind === "done" && phase.already ? (
        <AlreadyOnShelf bookId={phase.bookId} onOther={flow.reset} className={className} />
      ) : (
        <Busy flow={flow} className={className} />
      )}
    </div>
  );
}

/**
 * The room the upload panel takes, with nothing in it: the idle zone's box and the limits line, both unseen and out of the tab order.
 * A screen that will hold the panel for the maker shows this while it asks who this is, so the page does not jump when the panel mounts.
 */
export function UploadPanelRoom({ limits }: { limits?: LimitValues }) {
  return (
    <div className={styles.zoneWrap} aria-hidden="true" data-reserve="upload">
      <DropZoneRoom />
      <p className={styles.limitsLine} style={{ visibility: "hidden" }}>
        {limitsSentence(limits)}
      </p>
    </div>
  );
}

/** The title, the author as the shelf shows it (no bracket) and the page count of the book that is already on the shelf. */
export function AlreadyText({ book }: { book: LibraryBook | null }) {
  const author = authorLine(book?.author ?? "");
  const pages = book?.latest_edition?.page_total;
  return (
    <div className={styles.alreadyText}>
      <p className={styles.alreadyTitle}>{book?.title ?? "Your book"}</p>
      {author ? <p className={styles.alreadyMeta}>{author}</p> : null}
      {pages ? <p className={styles.alreadyMeta}>{plural(pages, "manga page")}</p> : null}
    </div>
  );
}

/** "Already on the shelf": one short line, the cover and "Open the book". No silent move. */
function AlreadyOnShelf({ bookId, onOther, className }: { bookId: string; onOther: () => void; className?: string }) {
  const [book, setBook] = useState<LibraryBook | null>(null);
  useEffect(() => {
    let alive = true;
    listBooks()
      .then((list) => alive && setBook(list.find((b) => b.id === bookId) ?? null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bookId]);
  const edition = book?.latest_edition;
  const { ref, svg } = useFirstPage(edition?.id, !!edition && edition.pages_accepted > 0);
  return (
    <section className={cx(styles.zoneCard, className)} data-zone="already" ref={ref as unknown as Ref<HTMLElement>}>
      <SpareInput />
      <div className={styles.already}>
        <p className={styles.alreadyLine}>{ALREADY_ON_SHELF}</p>
        <div className={styles.alreadyRow}>
          <div className={styles.alreadyCover}>
            <PageFrame state={svg ? "drawn" : "blank"} variant="cover">
              {svg ? <CoverSvg svg={svg} /> : null}
            </PageFrame>
          </div>
          <AlreadyText book={book} />
        </div>
        <div className={styles.alreadyActions}>
          <Button variant="primary" size="lg" href={`/books/${bookId}`} iconEnd={<ArrowRightIcon size={22} />} data-main-action="">
            Open the book
          </Button>
          <button type="button" className={styles.otherLink} onClick={onOther}>
            Choose a different PDF
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * A file goes up, or the PDF is read. The live region of the page (above) announces the change; the percent and the sent size
 * are hidden from a screen reader: the progress bar says them without a chatter.
 */
function Busy({ flow, className }: { flow: UploadFlow; className?: string }) {
  const phase = flow.phase;
  const now = useNow(1000, phase.kind === "reading");
  if (phase.kind === "idle" || phase.kind === "error") return null;
  const uploading = phase.kind === "uploading";
  const reading = phase.kind === "reading";
  const waiting = reading && (!phase.job || phase.job.status === "queued");
  const slow = reading && waiting && now - phase.since > 20000;
  const name = phase.file.name;
  const pct = uploading ? formatPercent(phase.fraction) : "";

  return (
    <section className={cx(styles.zoneCard, !uploading && styles.zoneRead, className)} data-zone={uploading ? "uploading" : "reading"}>
      <SpareInput />
      {uploading ? (
        <div className={styles.up}>
          <div className={styles.upFile}>
            <span className={styles.upTile} aria-hidden="true">
              <FileIcon size={30} strokeWidth={2} />
            </span>
            <span className={styles.upName}>
              <b className={styles.upBold}>{name}</b>
              <span className={styles.sent} aria-hidden="true">
                {uploadSentText(phase.file.size, phase.fraction)}
              </span>
            </span>
          </div>
          <p className={styles.upHead}>
            <span>Uploading</span>
            <span className={styles.percent} aria-hidden="true">
              {pct}
            </span>
          </p>
          <Meter bare label={`Uploading ${name}`} valueText={`${pct} of ${fileSizeText(phase.file.size)}`} fraction={phase.fraction} />
          <Button variant="secondary" size="sm" className={styles.cancel} data-focus-first="" iconStart={<CloseIcon size={18} strokeWidth={3} />} accessibleName="Cancel upload" onClick={flow.cancel}>
            Cancel
          </Button>
        </div>
      ) : (
        <>
          <Burst size={1100} className={styles.readBurst} />
          <div className={styles.read}>
            <Sfx text="FLIP FLIP" size={30} tilt={-5} className={styles.wide} />
            <Sfx text="FLIP FLIP" size={24} tilt={-5} className={styles.narrow} />
            {/* when the busy zone turns into this one, Cancel is gone: a keyboard user's focus comes here, not to the page's top */}
            <h2 className={styles.readTitle} tabIndex={-1} data-focus-first="">
              Reading your PDF
            </h2>
            <StepList
              className={styles.steps}
              current={phase.kind === "done" ? 3 : 1}
              steps={[
                { label: "Uploaded" },
                { label: phase.kind === "done" ? "Found the text" : waiting ? READING_STEP_WAITING : READING_STEP_NOW },
                { label: phase.kind === "done" ? "Counted sections and words" : READING_STEP_NEXT },
              ]}
            />
            {slow ? <Notice tone="wait">{UPLOAD_SLOW_TEXT}</Notice> : null}
            <p className={styles.readNote}>{phase.kind === "done" ? `${phase.summary} Opening the book.` : READING_NOTE}</p>
          </div>
        </>
      )}
    </section>
  );
}
