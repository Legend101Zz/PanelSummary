"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Modal } from "@/components/account/Modal";
import { SvgPage } from "@/components/SvgPage";
import {
  BookIcon,
  Button,
  ChapterLabel,
  ChatIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  GlobeIcon,
  LinkIcon,
  LockIcon,
  MailIcon,
  MoreIcon,
  PageIcon,
  PlaneIcon,
  PostIcon,
  RetryIcon,
  Skeleton,
  Starburst,
  type IconProps,
} from "@/components/ui";
import { API_URL, loadPage, type BookDetail } from "@/lib/api";
import { useReducedMotion } from "@/lib/hooks";
import { isSiteOwner, useMe } from "@/lib/me";
import { cardPath, linkCardPath, linkHref, sharedHref } from "@/lib/shareAddress";
import { SHARE_MENU } from "@/lib/shareWords";
import { SHARE, SHARED } from "@/lib/words";
import { shareTargets, titleForOthers } from "./shareLinks";
import { isKnown, useSecretLink } from "./useSecretLink";
import styles from "./ShareMenu.module.css";

/** So long "Copied!" stands on the button. */
const COPIED_MS = 2400;
/** So long the words stand that say that the browser did not copy. */
const REFUSED_MS = 8000;

/** What the menu has to know of a manga: a book of the API is one. */
export type ShareSubject = Pick<BookDetail, "id" | "title" | "author" | "owner_handle" | "visibility" | "mine" | "feed_edition_id" | "turning" | "title_for_others"> & Partial<Pick<BookDetail, "can_edit">>;

export interface ShareMenuProps {
  /** As the page behind has it now: it can become private, or public, while the menu is open. */
  book: ShareSubject;
  /** The part of it (the edition) that was on the screen: every address and picture here names it. */
  part: string | null;
  /** The page that was on the screen. */
  page?: number;
  onClose: () => void;
  /** Something about the manga or its link is not as the page behind has it: read the book again. */
  onChange?: () => void;
  returnFocusTo?: HTMLElement | null;
  closing?: boolean;
}

/**
 * Share a manga, or the page of it that is on the screen (frames B4ShareBook, B4ShareReader, B4SharePrivate and their phone frames): how the link looks in a
 * chat, the link to copy, and the ways to send it. A public manga has its normal link; a private one of one's own has none until the maker makes it.
 * The whole of it is loaded when somebody opens it (ShareButton.tsx). Neither the link nor what was sent where is kept anywhere.
 */
export function ShareMenu({ book, part, page, onClose, onChange, returnFocusTo, closing }: ShareMenuProps) {
  const me = useMe();
  const secret = useSecretLink(book, onChange);
  const { now, busy, problem } = secret;
  const root = useRef<HTMLDivElement>(null);
  const breaks = useId();
  const [choice, setChoice] = useState<"manga" | "page">("page");
  /** "Turn off this link" asks once. "asked": the answer was no, or it did not work, and the button is there again. */
  const [ask, setAsk] = useState<"no" | "asks" | "asked">("no");
  const state = busy ?? now.at;
  const [was, setWas] = useState(state);
  if (state !== was) {
    setWas(state);
    // in this very draw: after it the old button would stand there once more, with its old word
    if (!busy) setAsk(ask === "no" || (now.at !== "on" && now.at !== "unknown") ? "no" : "asked");
  }
  const asks = ask === "asks";

  // What had the focus can be gone after an answer or a press: then what stands in its place has it. On a low screen that is brought into view too.
  const next = now.at === "none" ? "make" : now.at === "unknown" ? "again" : now.at !== "on" ? null : asks ? "keep" : ask === "asked" ? "off" : "copy";
  const before = useRef(next);
  useLayoutEffect(() => {
    if (before.current === next) return;
    const to = next && root.current?.querySelector<HTMLElement>(`[data-share="${next}"]`);
    if (to && before.current) (to.closest("[data-share-off]") ?? to).scrollIntoView({ block: "nearest" });
    before.current = next;
    const has = document.activeElement;
    if (!has || has === document.body) (to || root.current?.closest<HTMLElement>("[role=dialog]"))?.focus({ preventScroll: true });
  }, [next]);

  const isPublic = now.at === "public";
  // page 1 is the manga itself: there is nothing to choose
  const asPage = isPublic && page && page > 1 ? page : undefined;
  const n = asPage && choice === "page" ? asPage : 1;
  const named = titleForOthers(book);
  const title = named && SHARED.tagTitle(named, n);
  /** `path`: of the picture that the tags of this very link name (lib/shareTags.ts). `instead`: see PreviewProps. */
  const preview = (path: string | null | undefined, instead?: PreviewProps["instead"]) => (
    <Preview key={path} src={path && API_URL + path} instead={instead} title={named} page={n} line={SHARED.tagLine(book.author, book.owner_handle)} />
  );
  const own = isSiteOwner(me);
  const send = (href: string) => <SendLink url={window.location.origin + href} title={title} />;
  const linked = (link: string) => (
    <div className={styles.part}>
      {/* a link that is being turned off is not to be taken along */}
      <div inert={busy === "off"} className={styles.going}>
        {send(linkHref(link, part))}
      </div>
      <div className={styles.off} data-share-off="">
        <div role={asks ? "group" : undefined} aria-label={asks ? SHARE_MENU.offAsk : undefined} className={styles.offRow}>
          {asks ? (
            <>
              {/* the harmless one stands where the finger is */}
              <Button key="keep" size="sm" data-share="keep" disabled={!!busy} onClick={() => setAsk("asked")}>
                {SHARE_MENU.offNo}
              </Button>
              <Button key="yes" size="sm" data-share="yes" aria-describedby={breaks} loading={busy === "off"} onClick={secret.turnOff}>
                {busy === "off" ? SHARE_MENU.goingOff : SHARE_MENU.offYes}
              </Button>
            </>
          ) : (
            <Button key="off" variant="quiet" size="sm" data-share="off" iconStart={<CloseIcon size={20} />} onClick={() => setAsk("asks")}>
              {SHARE_MENU.off}
            </Button>
          )}
        </div>
        <Line id={breaks} text={SHARE_MENU.offLine} problem={now.at === "on" ? problem : null} />
      </div>
    </div>
  );

  return (
    <Modal
      label={SHARE_MENU.label(book.title)}
      wide
      returnFocusTo={returnFocusTo}
      closing={closing}
      busy={busy === "off"}
      onClose={() => {
        // the page behind may be of a person or a manga that is not here any more: it goes after the words that say so, not under them
        if (now.at === "over" && now.stranger) void me.refresh();
        if (!isKnown(now)) onChange?.();
        onClose();
      }}
    >
      <div className={styles.head}>
        <ChapterLabel number="↗" size={20} className={styles.label}>
          {SHARE.share}
        </ChapterLabel>
      </div>
      <div ref={root} className={styles.body}>
        <p role="status" className="sr-only">
          {secret.told}
        </p>
        {isPublic ? (
          <>
            {preview(cardPath(book.id, n, part))}
            {asPage ? (
              <div role="radiogroup" aria-label={SHARE_MENU.what} className={styles.choices}>
                <Choice icon={BookIcon} on={choice === "manga"} choose={() => setChoice("manga")}>
                  {SHARE_MENU.manga}
                </Choice>
                <Choice icon={PageIcon} on={choice === "page"} choose={() => setChoice("page")}>
                  {SHARE_MENU.page(asPage)}
                </Choice>
              </div>
            ) : null}
            {send(sharedHref(book.id, n, part))}
            <p className={styles.where}>
              <GlobeIcon size={18} />
              {SHARE_MENU.public}
            </p>
          </>
        ) : now.at === "over" ? (
          <p role="alert" className={styles.note}>
            {now.says}
          </p>
        ) : (
          <>
            <div className={styles.note}>
              <LockIcon size={24} />
              <p>
                <b>{SHARE_MENU.private}</b> {own ? SHARE_MENU.privateLineSiteOwner : SHARE_MENU.privateLine}
              </p>
            </div>
            {now.at === "asking" ? preview(undefined) : now.at === "on" ? preview(now.card && linkCardPath(now.card, part)) : preview(null, [part, book.feed_edition_id])}
            <div className={styles.room} aria-busy={now.at === "asking" || undefined}>
              {now.at === "on" ? (
                linked(now.link)
              ) : (
                <>
                  {/* the room of the link and its buttons, so that nothing moves when the link is made or turned off */}
                  <div className={styles.reserve} aria-hidden="true" inert data-reserve="secret-link">
                    {linked("")}
                  </div>
                  <div className={styles.make}>
                    {now.at === "asking" ? (
                      <Skeleton className={styles.asking} />
                    ) : now.at === "none" ? (
                      <>
                        <Button variant="primary" size="lg" data-share="make" loading={busy === "make"} iconStart={<LinkIcon size={22} />} onClick={secret.make}>
                          {busy === "make" ? SHARE_MENU.making : SHARE_MENU.make}
                        </Button>
                        <Line text={own ? SHARE_MENU.noneSiteOwner : SHARE_MENU.none} problem={problem} />
                      </>
                    ) : (
                      <>
                        <p role="alert" className={styles.unknown}>
                          {now.says}
                        </p>
                        <Button data-share="again" iconStart={<RetryIcon size={20} />} onClick={secret.again}>
                          {SHARE_MENU.again}
                        </Button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** A sentence, and what a press said in its place: the higher of the two keeps the room. */
function Line({ id, text, problem }: { id?: string; text: string; problem: string | null }) {
  return (
    <div className={styles.line}>
      <p id={id} data-off={problem ? "" : undefined}>{text}</p>
      {problem ? <p role="alert">{problem}</p> : null}
    </div>
  );
}

function Choice({ icon: Icon, on, choose, children }: { icon: ComponentType<IconProps>; on: boolean; choose: () => void; children: ReactNode }) {
  return (
    <label className={styles.choice}>
      <input type="radio" name="share-what" checked={on} onChange={choose} />
      <Icon size={18} />
      {children}
    </label>
  );
}

export interface PreviewProps {
  /** The picture. undefined: which it is, is not known yet; null: there is none, or nobody could say. */
  src: string | null | undefined;
  /** Where there is no link yet, and so no picture: the first page of the first of these editions that has one stands there. Never for a picture that was refused: the chat will not have it either. */
  instead?: (string | null | undefined)[];
  /** null: nobody has said what others read. */
  title: string | null;
  page: number;
  line: string;
}

/** How the link looks in a chat: the real picture and the words of its tags (lib/shareTags.ts). Its place is held from the start; the server can take seconds to draw it. */
export function Preview({ src, instead, title, page, line }: PreviewProps) {
  const [state, setState] = useState<"loading" | "here" | "none">(src === null ? "none" : "loading");
  const [art, setArt] = useState<string | null>(null);
  const editions = instead?.filter(Boolean).join();
  useEffect(() => {
    if (!editions) return;
    let left = false;
    (async () => {
      for (const edition of editions.split(",")) {
        const first = await loadPage(edition, 1).catch(() => null);
        if (left) return;
        if (first?.svg) return setArt(first.svg);
      }
    })();
    return () => void (left = true);
  }, [editions]);
  return (
    <figure aria-label={SHARE_MENU.preview} className={styles.preview}>
      <div className={styles.picture}>
        {state === "loading" ? <Skeleton className={styles.fill} /> : null}
        {src && state !== "none" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" width={1200} height={630} className={styles.fill} data-here={state === "here" || undefined} onLoad={() => setState("here")} onError={() => setState("none")} />
        ) : null}
        {state !== "none" ? null : !instead ? <p className={styles.noPicture}>{SHARE_MENU.noPicture}</p> : art ? <SvgPage svg={art} decorative className={styles.fill} /> : null}
      </div>
      <figcaption>
        {title ? (
          <p className={styles.tagTitle}>
            <span>{title}</span>
            {SHARED.tagTitle("", page)}
          </p>
        ) : null}
        <p className={styles.tagLine}>{line}</p>
        <p className={styles.host}>{window.location.host}</p>
      </figcaption>
    </figure>
  );
}

/** The link in its field, the button that copies it, and the places it can be sent to. */
export function SendLink({ url, title }: { url: string; title: string | null }) {
  const field = useRef<HTMLInputElement>(null);
  const reduced = useReducedMotion();
  const [end, setEnd] = useState<{ of: string; copied: boolean; nth: number } | null>(null);
  /** For a screen reader. It is emptied by each press, or the same words again would be no news. */
  const [told, setTold] = useState("");
  const presses = useRef(0);
  const words = useRef<HTMLParagraphElement>(null);
  // what was copied is the link of that moment: with another one chosen since, it says nothing
  const copied = end?.of === url && end.copied;
  const refused = end?.of === url && !end.copied;
  useEffect(() => {
    if (!end) return;
    const timer = window.setTimeout(() => setEnd(null), end.copied ? COPIED_MS : REFUSED_MS);
    // they stand over what is above the link: on a low screen, with large letters, that part is out of view
    if (!end.copied) words.current?.scrollIntoView({ block: "nearest" });
    return () => window.clearTimeout(timer);
  }, [end]);

  const copy = async () => {
    const nth = ++presses.current;
    setTold("");
    try {
      await navigator.clipboard.writeText(url);
      setEnd({ of: url, copied: true, nth });
      setTold(SHARE_MENU.toldCopied);
    } catch {
      field.current?.focus();
      field.current?.select();
      setEnd({ of: url, copied: false, nth });
    }
  };
  const to = shareTargets(url, title);
  const places = [
    ["whatsapp", ChatIcon],
    ["x", PostIcon],
    ["telegram", PlaneIcon],
    ["email", MailIcon],
  ] as const;

  return (
    <>
      <div className={styles.linkRow}>
        <label className={styles.field}>
          <LinkIcon size={20} />
          {/* "off": the browser keeps what stands in a field for a reload, and a secret link is to be kept nowhere */}
          <input ref={field} readOnly value={url} aria-label={SHARE_MENU.link} autoComplete="off" spellCheck={false} />
        </label>
        <div className={styles.copy}>
          <Button variant="primary" fullWidth data-share="copy" iconStart={copied ? <CheckIcon size={20} strokeWidth={3} /> : <CopyIcon size={20} />} onClick={() => void copy()}>
            {/* both words, so the button keeps its size */}
            <span className={styles.words}>
              <span data-off={copied ? "" : undefined}>{SHARE_MENU.copy}</span>
              <span data-off={copied ? undefined : ""}>{SHARE_MENU.copied}</span>
            </span>
          </Button>
          {copied && !reduced ? (
            <span className={styles.burst}>
              <Starburst text={SHARE_MENU.burst} colour="sky" size={20} width={104} height={64} tilt={8} pop />
            </span>
          ) : null}
        </div>
        <p role="status" className="sr-only">
          {copied ? told : ""}
        </p>
        {refused ? (
          // a new one each time: it is said again
          <p key={end.nth} ref={words} role="alert" className={styles.refused}>
            {SHARE_MENU.notCopied}
          </p>
        ) : null}
      </div>
      <div role="group" aria-label={SHARE_MENU.to} className={styles.places}>
        {places.map(([name, Icon]) => (
          // not a new window for a mail program: it would stay behind, empty
          <a key={name} href={to[name]} target={name === "email" ? undefined : "_blank"} rel="noopener noreferrer" className={styles.place}>
            <span className={styles.ring}>
              <Icon size={24} />
            </span>
            {SHARE[name]}
          </a>
        ))}
        {"share" in navigator ? (
          // whoever closes the device's menu has changed their mind: nothing went wrong
          <button type="button" aria-label={SHARE_MENU.moreName} className={styles.place} onClick={() => void navigator.share(title ? { title, url } : { url }).catch(() => undefined)}>
            <span className={styles.ring}>
              <MoreIcon size={24} />
            </span>
            {SHARE.more}
          </button>
        ) : null}
      </div>
    </>
  );
}
