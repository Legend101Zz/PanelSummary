"use client";

import Link from "next/link";
import { useEffect } from "react";
import { fetchAhead } from "@/lib/fetchAhead";
import { usePoll } from "@/lib/hooks";
import type { FreeState } from "@/lib/api";
import { isMember, useCanMake, useMe } from "@/lib/me";
import { useSignIn } from "@/components/account/SignInProvider";
import { useFree } from "@/components/book/useFree";
import { ArrowLeftIcon, BookIcon, Button, ChapterLabel, FileIcon, PagesIcon, PersonIcon, Skeleton, TextLink, UploadIcon } from "@/components/ui";
import { ADD_BOOK_LEDE, LOADING, NEW_MANGA_PUBLIC, PRIVACY_LINK, SIGN_IN, UPLOAD_TOLD, VISITOR, shelfButton, usedUpLine, whatHappensNext, whatWorks, type LimitValues, type WorksIcon } from "@/lib/words";
import { MakeSoon } from "./MakeSoon";
import { OfflineGate } from "./OfflineGate";
import { UploadPanel, lostUpload } from "./UploadPanel";
import { useServerStatus } from "./useServerStatus";
import { useUploadFlow, type UploadFlow } from "./useUploadFlow";
import { makeView } from "./views";
import styles from "./add.module.css";

const WORKS_ICON: Record<WorksIcon, typeof FileIcon> = { file: FileIcon, book: BookIcon, upload: UploadIcon, pages: PagesIcon };

/**
 * /upload. Only the person who can make manga gets the upload screen (makeView): a guest who may make manga once signed in gets the
 * sign-in dialog over one line, anyone else gets "Making new manga is closed right now." (or that it opens soon). While we are still asking who this is, a hidden skeleton.
 * If the server did not answer, the page title, the offline band and a way to ask again (no making control: we do not know who this is).
 */
export function AddBookScreen() {
  const me = useMe();
  const view = makeView(me);
  if (view === "maker") return <AddBook />;
  if (view === "sign-in") return <SignInToMake />;
  if (view === "soon") return <MakeSoon />;
  // the server did not answer: the band and a way to ask again, with no making control (we do not know who this is)
  if (me.status === "offline") return <UploadOffline refresh={me.refresh} />;
  return <UploadSkeleton />;
}

/**
 * /upload while we ask who this is: one "Loading" line for a screen reader and a hidden box of skeleton blocks (a title and a line; for the
 * maker's view also a gap and a drop-zone block). The stylesheet sizes the box for the view this browser last saw (guest, member or maker), so the page holds the
 * right height. That is space only: no control, no word of the page, and nothing here comes from the remembered view.
 */
function UploadSkeleton() {
  return (
    <main id="main" aria-busy="true" data-skeleton="upload">
      <p role="status" className="sr-only">
        {LOADING}
      </p>
      <div className={styles.skelBox} aria-hidden="true">
        <div className={styles.skelGap} aria-hidden="true" />
        <Skeleton shape="block" className={styles.skelTitle} />
        <Skeleton shape="block" className={styles.skelLine} />
        <Skeleton shape="block" className={styles.skelZone} />
      </div>
    </main>
  );
}

/** /upload while the server does not answer: the offline band, "Try again" asking `me` again, and the same ask every few seconds until it answers. */
function UploadOffline({ refresh }: { refresh: () => Promise<void> | void }) {
  usePoll(refresh, 4000, true);
  return (
    <main id="main">
      <h1 className={styles.h1}>Add a book</h1>
      <OfflineGate onRetry={() => void refresh()} />
    </main>
  );
}

/** A guest at /upload: the sign-in dialog opens at once, over the line that says why. Closing it leaves the line and a button to open it again. */
function SignInToMake() {
  const signIn = useSignIn();
  const canMake = useCanMake();
  useEffect(() => {
    signIn.open(null);
    // once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <main id="main" className={styles.soon}>
      <h1 className={styles.h1}>{VISITOR.signInToMake}</h1>
      <div className={styles.soonActions}>
        <Button variant="primary" size="lg" iconStart={<PersonIcon size={20} />} onClick={(e) => signIn.open(e.currentTarget)}>
          {SIGN_IN.railButton}
        </Button>
        <Button href="/" variant="secondary" size="lg">
          {shelfButton(canMake)}
        </Button>
      </div>
    </main>
  );
}

/** Add a book at /upload. Every limit is shown before the upload (#49). A real <input type="file"> is in the drop zone. */
function AddBook() {
  const { status, refresh } = useServerStatus();
  const limits = status?.limits;
  const flow = useUploadFlow(limits?.max_pdf_size_mb);
  const offline = status === null || (flow.phase.kind === "error" && flow.phase.offline);
  const me = useMe();
  const member = isMember(me);
  const { state: free } = useFree(member, false);
  return (
    <AddBookView
      member={member}
      free={free}
      startsPublic={me.user?.default_visibility !== "private"}
      flow={flow}
      limits={limits}
      offline={offline}
      onRetry={() => {
        flow.reset();
        refresh();
      }}
    />
  );
}

export interface AddBookViewProps {
  flow: UploadFlow;
  limits?: LimitValues;
  offline: boolean;
  onRetry: () => void;
  /** A member draws with free pages: before a PDF is chosen they read what is sent and what is kept, and no cost is named. */
  member?: boolean;
  /** Their free pages as the server says now; null while that is not known: then nothing is said about them. */
  free?: FreeState | null;
  /** A new manga of theirs is public from the start (Settings, Privacy): only then they read that it is. */
  startsPublic?: boolean;
}

/** The screen for a given flow. The zone changes with the phase of the upload; the two panels beside it stay. */
export function AddBookView({ flow, limits, offline, onRetry, member = false, free = null, startsPublic = true }: AddBookViewProps) {
  const kind = flow.phase.kind;
  // a file goes up or is read (the frames of these states have no "What works" on a phone); a book already on the shelf is a result
  const busy = kind === "uploading" || kind === "reading" || (flow.phase.kind === "done" && !flow.phase.already);
  // no page left: a book can still be added, but not drawn. It is said before the chooser, in the place of the promise to draw it
  const usedUp = member && free?.left === 0 ? free : null;
  return (
    <main id="main" className={styles.main} data-state={kind} data-busy={busy ? "" : undefined}>
      {offline ? <OfflineGate onRetry={onRetry} more={lostUpload(flow.phase)} /> : null}
      <ChapterLabel number="01" size={20} as="p" className={styles.chapter}>
        New volume
      </ChapterLabel>
      <div className={styles.title}>
        <header className={styles.head}>
          <Link href="/" prefetch={fetchAhead("/")} className={styles.back} aria-label="Back to My shelf">
            <ArrowLeftIcon size={24} />
          </Link>
          <h1 className={styles.h1}>Add a book</h1>
        </header>
        <p className={styles.lede}>{usedUp ? <b>{usedUpLine(usedUp.limit)}</b> : ADD_BOOK_LEDE}</p>
      </div>
      <div className={styles.row}>
        <div className={styles.zoneCol}>
          <UploadPanel flow={flow} limits={limits} limitsLine={false} />
          {member ? (
            <div className={styles.told}>
              <p>{UPLOAD_TOLD.sent}</p>
              {startsPublic ? <p>{NEW_MANGA_PUBLIC}</p> : null}
              <p>{UPLOAD_TOLD.kept}</p>
              {/* on a line of its own: the link is as tall as a target must be, and inside the text it would push the lines apart */}
              <div>
                <TextLink href="/privacy">{PRIVACY_LINK}</TextLink>
              </div>
            </div>
          ) : null}
        </div>
        <div className={styles.side}>
          <section className={styles.works} aria-labelledby="works-h">
            <h2 id="works-h" className={styles.kick}>
              What works
            </h2>
            <ul className={styles.worksList}>
              {whatWorks(limits).map((w) => {
                const Icon = WORKS_ICON[w.icon];
                return (
                  <li key={w.bold} className={styles.worksItem}>
                    <Icon size={22} className={styles.worksIcon} />
                    <span className={styles.worksText}>
                      <b>{w.bold}</b>
                      {w.soft ? (
                        <>
                          <br />
                          <span className={styles.soft}>{w.soft}</span>
                        </>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
          <section className={styles.next} aria-labelledby="next-h">
            <h2 id="next-h" className={styles.kick}>
              What happens next
            </h2>
            <ol className={styles.nextList}>
              {whatHappensNext(member, !!usedUp).map((n, i) => (
                <li key={n.bold} className={styles.nextItem}>
                  <span className={styles.nextNum} aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className={styles.nextText}>
                    <b>{n.bold}</b>
                    <br />
                    <span className={styles.soft}>{n.soft}</span>
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </main>
  );
}
