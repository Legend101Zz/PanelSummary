"use client";

import type { ReactNode } from "react";
import { Button, Notice, PlusIcon, RetryIcon, Sfx, StatusLine, CheckIcon, ProblemIcon } from "@/components/ui";
import type { ServerStatus } from "@/lib/api";
import { isSiteOwner, useMe } from "@/lib/me";
import { useOperatorHints } from "@/lib/operator";
import { EMPTY_SHELF_HEADING, EMPTY_SHELF_LINE, EMPTY_SHELF_LINE_SHORT, FIRST_RUN_KEY, limitsSentence, workerStatusLine } from "@/lib/words";
import { OfflineGate } from "./OfflineGate";
import { SampleCard } from "./SampleCard";
import { Plank, ShelfLabel, StandFrame } from "./Stand";
import { useSample } from "./useSample";
import stand from "./stand.module.css";
import styles from "./shelf.module.css";

/**
 * The empty shelf (B2ShelfEmpty): ONE screen, the shelf's own, not a wizard and not a redirect. The title, the server status in one line
 * (a full block only when something is wrong), the limits, and the stand with an empty dotted slot, the "…" and the one
 * orange action "Make your own manga" (to /upload), a quiet "Or read the sample first", and under it the second row (`saved`).
 * On a desktop the words stand on the shelf beside the slot; on a phone they come before the stand.
 */
export function FirstRun({ status, onRefresh, canMake, saved }: { status: ServerStatus | null | undefined; onRefresh: () => void; /** The person is the maker: only then does the shelf offer the orange "Make your own manga". */ canMake: boolean; /** The second row, for somebody we know. */ saved?: ReactNode }) {
  const sample = useSample();
  return (
    <main id="main" className={styles.emptyMain}>
      {status === null ? <OfflineGate onRetry={onRefresh} checkAgain /> : null}
      <h1 className={styles.h1}>My shelf</h1>
      {status !== null ? <StatusSummary status={status} onRefresh={onRefresh} /> : null}
      <p className={styles.limitsLine}>{limitsSentence(status?.limits)}</p>
      <div className={styles.emptyIntro}>
        <p className={styles.emptyHeading}>{EMPTY_SHELF_HEADING}</p>
        <p className={styles.emptyLine}>{EMPTY_SHELF_LINE_SHORT}</p>
        {canMake ? (
          <Button href="/upload" variant="primary" fullWidth iconStart={<PlusIcon size={20} />}>
            Make your own manga
          </Button>
        ) : null}
        <SampleCard sample={sample} />
      </div>
      <StandFrame>
        <section aria-labelledby="shelf-made" className={stand.section}>
          <ShelfLabel id="shelf-made" />
          <div className={stand.emptyRow}>
            <span aria-hidden="true" className={stand.firstSlot}>
              <span className={stand.firstPlus}>+</span>
              <span className={stand.firstWord}>
                <span className={stand.deskOnly}>{EMPTY_SHELF_HEADING}</span>
                <span className={stand.phoneOnly}>Your first volume</span>
              </span>
            </span>
            <div className={stand.emptyText}>
              <span className={stand.deskOnly}>
                <Sfx text="…" size={52} tilt={0} />
              </span>
              <span className={stand.phoneOnly}>
                <Sfx text="…" size={44} tilt={0} />
              </span>
              <div className={styles.emptyWords}>
                <p className={styles.emptyHeading}>{EMPTY_SHELF_HEADING}</p>
                <p className={styles.emptyLine}>{EMPTY_SHELF_LINE}</p>
                {canMake ? (
                  <Button href="/upload" variant="primary" size="lg" iconStart={<PlusIcon size={22} />}>
                    Make your own manga
                  </Button>
                ) : null}
                <SampleCard sample={sample} />
              </div>
            </div>
          </div>
          <Plank />
        </section>
        {saved}
      </StandFrame>
    </main>
  );
}

/** One line: the server, the job runner and the key. A full block only for "no key"; "not reachable" is the offline band. */
function StatusSummary({ status, onRefresh }: { status: ServerStatus | undefined; onRefresh: () => void }) {
  // where the key lives is for the person who runs the site
  const hints = useOperatorHints();
  // the server's status, the line while it is asked included, is for that person only
  const siteOwner = isSiteOwner(useMe());
  if (!siteOwner) return null;
  if (status === undefined) return <StatusLine tone="wait">Checking the PanelSummary server</StatusLine>;
  // the reduced answer (anyone but the site owner) has no runner and no worker: there is nothing of the server's inside to say
  if (!status.runner || !status.worker) return null;
  const items: { ok: boolean; text: string }[] = [
    { ok: true, text: "PanelSummary server reachable" },
    { ok: status.runner.running, text: status.runner.running ? "Job runner running" : "Job runner not running" },
    workerStatusLine(status.worker),
  ];
  return (
    <>
      <ul className={styles.statusLine} aria-label="Server status">
        {items.map((i) => (
          <li key={i.text} className={i.ok ? undefined : styles.statusBad}>
            {i.ok ? <CheckIcon size={16} /> : <ProblemIcon size={16} />}
            {i.text}
          </li>
        ))}
      </ul>
      {hints && status.worker.reachable && !status.worker.key_set && !status.worker.replay ? (
        // the stylesheet counts this block in the height above the stand
        <div className={styles.block} data-key-notice="">
          <Notice tone="needs" role="alert" title={FIRST_RUN_KEY.title}>
            {FIRST_RUN_KEY.body}
          </Notice>
          <Button variant="secondary" size="sm" iconStart={<RetryIcon size={20} />} onClick={onRefresh}>
            Check again
          </Button>
        </div>
      ) : null}
    </>
  );
}
