"use client";

import { useId, useRef, useState } from "react";
import type { DragEvent, ReactNode } from "react";
import { FileIcon, ProblemIcon, UploadIcon } from "./icons";
import { Burst, Sfx, Starburst } from "./Sfx";
import { cx } from "./cx";
import motifs from "./motifs.module.css";
import styles from "./DropZone.module.css";

export interface DropZoneProps {
  /** Called with the first file, from a drop or from the chooser. `extra` is how many more files were dropped (they are ignored). */
  onFile: (file: File, info: { extra: number }) => void;
  /** The error layout of a screen, set inside the zone (role="alert"). The chooser stays in the page, after it. */
  error?: ReactNode;
  disabled?: boolean;
  /** The title on a desktop; `phoneTitle` is the title on a phone ("Add a PDF"). */
  title?: string;
  phoneTitle?: string;
  /** The line under the title: "or" on a desktop, `phoneSubtitle` on a phone. */
  subtitle?: string;
  phoneSubtitle?: string;
  /** A sentence in place of both titles, for a zone whose title would promise too much. The line under it is then `phoneSubtitle` at every width. */
  sentence?: string;
  buttonLabel?: string;
  /** Buttons that come before the chooser in the error state (the orange "Try again"). The chooser then turns secondary. */
  errorActions?: ReactNode;
  accept?: string;
  className?: string;
}

/**
 * The drop place (design B drop zone): a thick dashed ink edge on screen tone with faint speed lines, a tilted file tile
 * and the orange "Choose a PDF". A REAL <input type="file"> sits inside the label (visually hidden), so a click, a keyboard
 * press and a test script all use it. Drag-over: the edge turns solid, the zone fills with sky blue, lifts a little and
 * shouts DROP!. A browser does not tell the name of a file that is still being dragged, so the zone does not show one.
 * Several files: the first is used and the zone says so. With `error` the zone holds the error layout of the screen.
 */
export function DropZone({
  onFile,
  error,
  disabled = false,
  title = "Drop a PDF here",
  phoneTitle = "Add a PDF",
  subtitle = "or",
  phoneSubtitle = "From your files. You can also drop one here.",
  sentence,
  buttonLabel = "Choose a PDF",
  accept = "application/pdf,.pdf",
  className,
  errorActions,
}: DropZoneProps) {
  const [over, setOver] = useState(false);
  const [extra, setExtra] = useState(0);
  const depth = useRef(0);
  const noteId = useId();

  const take = (files: FileList | File[] | null | undefined) => {
    const list = files ? Array.from(files) : [];
    if (!list.length) return;
    setExtra(list.length - 1);
    onFile(list[0], { extra: list.length - 1 });
  };
  const onDragEnter = (e: DragEvent) => {
    if (disabled) return;
    e.preventDefault();
    depth.current += 1;
    setOver(true);
  };
  const onDragLeave = () => {
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setOver(false);
  };
  const onDragOver = (e: DragEvent) => {
    if (disabled) return;
    e.preventDefault();
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    depth.current = 0;
    setOver(false);
    if (disabled) return;
    take(e.dataTransfer?.files);
  };

  const secondary = Boolean(error && errorActions);
  const chooser = (
    <label className={cx(styles.choose, secondary && styles.chooseSecondary)} aria-disabled={disabled || undefined} data-main-action={secondary ? undefined : ""}>
      <input
        className={styles.input}
        type="file"
        accept={accept}
        disabled={disabled}
        aria-describedby={extra > 0 ? noteId : undefined}
        onChange={(e) => {
          take(e.target.files);
          e.target.value = "";
        }}
      />
      <UploadIcon size={22} strokeWidth={2.4} />
      {buttonLabel}
    </label>
  );
  const extraNote = extra > 0 ? (
    <p id={noteId} className={styles.extra} role="status">
      {`You dropped ${extra + 1} files. Only the first one is added.`}
    </p>
  ) : null;
  const zone = over ? "over" : error ? "error" : "idle";

  return (
    <div className={cx(styles.zone, zone === "idle" && motifs.tone, zone === "over" && styles.over, zone === "error" && styles.hasError, className)} data-zone={zone} onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDragOver={onDragOver} onDrop={onDrop}>
      {/* The screen-reader line for a file over the zone. It is always in the page, so a change in it is announced. */}
      <p className={styles.srv} role="status">
        {over ? "A file is over the drop zone. Let go to add it. If you drop more than one, only the first is added." : ""}
      </p>
      {over ? (
        <>
          <Burst size={1100} />
          <Starburst text="DROP!" colour="sky" size={44} width={250} height={170} pop className={styles.drop} />
          <div className={styles.stack}>
            <span className={cx(styles.tile, styles.tileOver)} aria-hidden="true">
              <FileIcon size={56} strokeWidth={2} />
            </span>
            <p className={styles.title}>Let go to add it</p>
            {/* the chooser (and its input) stays in the page while a file is over; only its look is gone */}
            <div className={styles.gone}>{chooser}</div>
          </div>
        </>
      ) : error ? (
        <div className={styles.errorStack} role="alert">
          {error}
          <div className={styles.errorActions}>
            {errorActions}
            {chooser}
          </div>
          {extraNote}
        </div>
      ) : (
        <>
          <Burst size={1100} className={styles.burstIdle} />
          <div className={styles.stack}>
            <span className={styles.tile} aria-hidden="true">
              <FileIcon size={48} strokeWidth={2} className={styles.tileIcon} />
            </span>
            {sentence ? (
              <p className={styles.sentence}>{sentence}</p>
            ) : (
              <p className={styles.title}>
                <span className={styles.wide}>{title}</span>
                <span className={styles.narrow}>{phoneTitle}</span>
              </p>
            )}
            <p className={styles.sub}>
              <span className={styles.wide}>{sentence ? phoneSubtitle : subtitle}</span>
              <span className={styles.narrow}>{phoneSubtitle}</span>
            </p>
            {chooser}
            {extraNote}
          </div>
        </>
      )}
    </div>
  );
}

/** The room of an idle drop zone with nothing in it and nothing to see: the same box (edge, padding, minimum height), so a screen that will hold the zone can keep its place until it knows it may. */
export function DropZoneRoom() {
  return <div className={styles.zone} aria-hidden="true" style={{ visibility: "hidden" }} />;
}

/**
 * The error layout of the zone (design B upload errors): a hatched warning tile, the "?!" lettering, a Dela title,
 * one sentence about the file and, when there is one, "What to do:". Pass it as the `error` of a DropZone.
 */
export function DropZoneError({ title, what, todo }: { title: string; what: string | null; todo?: string | null }) {
  return (
    <>
      <div className={styles.errHead}>
        <span className={styles.hatch} aria-hidden="true">
          <ProblemIcon size={34} />
        </span>
        <Sfx text="?!" size={48} className={styles.errWide} />
        <Sfx text="?!" size={38} className={styles.errNarrow} />
      </div>
      <h2 className={styles.errTitle}>{title}</h2>
      {what ? <p className={styles.errText}>{what}</p> : null}
      {todo ? (
        <p className={styles.errText}>
          <b>What to do:</b> {todo}
        </p>
      ) : null}
    </>
  );
}
