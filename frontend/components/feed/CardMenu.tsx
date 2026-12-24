"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { anotherModalOpen } from "@/components/account/deleteAccount";
import { usePresence } from "@/components/account/presence";
import { ReportDialog } from "@/components/report/ReportDialog";
import { FlagIcon, IconButton, MoreIcon } from "@/components/ui";
import { REPORT } from "@/lib/words";
import styles from "./CardMenu.module.css";

/** Keys that turn a page or go to another manga: not while the menu is open. */
const PAGE_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

export interface CardMenuProps {
  bookId: string;
  /** The secret link that this person reads it with. */
  link?: string;
  /** false: a card that only waits beside the one on the screen. Its menu closes. */
  current?: boolean;
  /** The server says that the manga is not there (any more), and the person has read that. */
  onGone: () => void;
}

/**
 * "More about this manga", on somebody else's manga: the way to report it, for a guest too. Where the menu opens is for the place to say
 * (CardMenu.module.css), because a card cuts off what stands outside it.
 */
export function CardMenu({ bookId, link, current = true, onGone }: CardMenuProps) {
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [wanted, setWanted] = useState(false);
  const open = wanted && current;
  // each opening is a new dialog, with nothing in it
  const [report, setReport] = useState({ open: false, nth: 0 });
  const { mounted, closing } = usePresence(report.open);

  const inside = (what: string) => root.current?.querySelector<HTMLElement>(what) ?? null;
  const focus = (what: string) => inside(what)?.focus({ preventScroll: true });
  const close = () => {
    focus("button");
    setWanted(false);
  };

  useEffect(() => {
    if (!current) setWanted(false);
  }, [current]);
  useLayoutEffect(() => {
    if (open) focus("[role=menuitem]");
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onPress = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key !== "ArrowDown") return;
      e.preventDefault();
      setWanted(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") close(); // and on from its button
    else if (PAGE_KEYS.has(e.key)) e.preventDefault();
  };

  return (
    <>
      <div ref={root} className={styles.root} onKeyDown={onKeyDown}>
        <IconButton label={REPORT.menu} icon={<MoreIcon size={24} strokeWidth={3} />} expanded={open} aria-haspopup="menu" aria-controls={open ? menuId : undefined} onClick={() => setWanted(!open)} />
        {open ? (
          <div id={menuId} role="menu" aria-label={REPORT.menu} className={styles.menu}>
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              onClick={() => {
                close();
                if (!anotherModalOpen(document)) setReport((r) => ({ open: true, nth: r.nth + 1 }));
              }}
            >
              <FlagIcon size={20} />
              {REPORT.item}
            </button>
          </div>
        ) : null}
      </div>
      {mounted
        ? createPortal(
            <ReportDialog
              key={report.nth}
              bookId={bookId}
              link={link}
              onClose={(gone) => {
                setReport((r) => ({ ...r, open: false }));
                if (gone) onGone();
              }}
              returnFocusTo={inside("button")}
              closing={closing}
            />,
            document.body,
          )
        : null}
    </>
  );
}
