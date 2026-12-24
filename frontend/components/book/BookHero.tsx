"use client";

import type { CSSProperties, ReactNode } from "react";
import type { BookDetail, EditionDetail, LibraryBook } from "@/lib/api";
import { useSignedIn } from "@/lib/me";
import { FEED, bookFacts, kickerParts, shelfLabel } from "@/lib/words";
import { Badge, Burst, CheckIcon, ClockIcon, CloseIcon, NotDrawnIcon, PauseIcon, PencilIcon, Skeleton, TextLink, formatCount } from "@/components/ui";
import { feedHref } from "@/components/feed/feedLogic";
import { canSave } from "@/components/reader/fin";
import { authorLine, heroTitleSize, inkedFraction } from "@/components/shelf/spine";
import { stateBadge } from "./pageState";
import { Volume, type HeroState } from "./Volume";
import styles from "./book-hero.module.css";

export type { HeroState };

export interface BookHeroProps {
  book: BookDetail;
  /** The newest edition, or null before the first run. */
  edition: EditionDetail | null;
  state: HeroState;
  /** Page 1, once drawn and loaded: the cover of the volume. */
  coverSvg: string | null;
  /** The body of the state: on a desktop it sits in the column beside the volume, on a phone under the hero row. */
  children?: ReactNode;
  /** A book that is not yours: the kicker says who made it ("Book by A · made by @handle"). Without it the kicker says "made by you". */
  madeBy?: { handle: string | null };
}

/** The badge of a hero state: its words, tone, icon and shape (book-page.md section 6). */
function heroBadge(state: HeroState, edition: EditionDetail | null) {
  if (state === "loading") return <Skeleton shape="line" width={130} height={30} />;
  if (state === "reading") return <Badge icon={<ClockIcon />}>Reading the PDF</Badge>;
  const missing = edition ? edition.pages.filter((p) => p.status !== "accepted").length : 0;
  const { text, tone } = stateBadge(state, { missing, paused: edition?.provider_stop?.code === "OWN_KEY_AWAY" });
  switch (tone) {
    case "plain":
      return (
        <Badge shape="dashed" icon={state === "queued" ? <ClockIcon /> : <NotDrawnIcon />}>
          {text}
        </Badge>
      );
    case "sky":
      return (
        <Badge tone="sky" icon={<PencilIcon />}>
          {text}
        </Badge>
      );
    case "sun":
      return (
        <Badge tone="sun" icon={<PauseIcon />}>
          {text}
        </Badge>
      );
    case "ink":
      return (
        <Badge tone="ink" icon={<CheckIcon />}>
          {text}
        </Badge>
      );
    case "warn":
      return (
        <Badge tone="warn" icon={<CloseIcon />}>
          {text}
        </Badge>
      );
  }
}

/**
 * The top of the book page in every state (book-page.md sections 1 and 2): the link back to where the book stands (the shelf, or the feed for somebody else's that is not saved), the volume with speed lines
 * behind it, the kicker, the title at its hero size, the state badge and the PDF line. The body of the state comes as children.
 * It holds no action of its own: the buttons of each state are the page's.
 */
/** What the hero says about who made the book: nothing extra for the person who did ("made by you"), the owner's handle for anyone else. */
export function heroMadeBy(book: Pick<BookDetail, "mine" | "owner_handle">): { handle: string | null } | undefined {
  return book.mine ? undefined : { handle: book.owner_handle };
}

export function BookHero({ book, edition, state, coverSvg, children, madeBy }: BookHeroProps) {
  const total = edition ? edition.page_total || edition.pages.length : 0;
  const drawn = edition ? edition.pages.filter((p) => p.status === "accepted").length : 0;
  const asLibrary: LibraryBook = { ...book, latest_edition: edition ? { id: edition.id, status: edition.status, page_total: total, pages_accepted: drawn } : null };
  // a PDF that could not be read: its page count when the parser got that far (the frame's "jataka-tales-scan.pdf, 34 pages";
  // the API serves no file name, and the title is already made from it). The badge and the run note say what went wrong.
  const facts =
    book.status === "parsed" ? bookFacts(book) : book.status === "failed" && book.page_count > 0 ? `PDF: ${formatCount(book.page_count)} pages` : null;
  const titleStyle = { fontSize: heroTitleSize(book.title, false), "--title-phone": `${heroTitleSize(book.title, true)}px` } as CSSProperties;
  const author = authorLine(book.author ?? ""); // as the spine shows it: no bracket
  const signedIn = useSignedIn();
  const inFeed = canSave(book) && !book.saved;
  const kicker = madeBy ? kickerParts(author, madeBy.handle, false) : kickerParts(author, null, true);

  return (
    <div className={styles.top}>
      <div className={styles.back}>
        <TextLink href={inFeed ? feedHref(book.id) : "/shelf"} kind="back">
          {inFeed ? FEED.label : shelfLabel(signedIn)}
        </TextLink>
      </div>
      <div className={styles.hero} data-state={state}>
        <div className={styles.coverWrap}>
          <Burst size={820} className={styles.burst} />
          <Volume book={book} state={state} coverSvg={coverSvg} drawn={drawn} total={total} inked={inkedFraction(asLibrary)} />
        </div>
        <div className={styles.info}>
          <p className={styles.kicker}>
            {madeBy ? (
              <span>
                {kicker.lead}
                {kicker.handle ? (
                  <span className={styles.handle} data-part="handle">
                    {kicker.handle}
                  </span>
                ) : null}
              </span>
            ) : author ? (
              <>
                <span className={styles.wide}>{kicker.lead}</span>
                <span className={styles.narrow}>By {author}</span>
              </>
            ) : (
              <span>{kicker.lead}</span>
            )}
          </p>
          <h1 className={styles.title} style={titleStyle}>
            {book.title}
          </h1>
          <div className={styles.meta}>
            {heroBadge(state, edition)}
            {facts ? <span className={styles.facts}>{facts}</span> : null}
          </div>
        </div>
        {children ? <div className={styles.body}>{children}</div> : null}
      </div>
    </div>
  );
}
