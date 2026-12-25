"use client";

import Link from "next/link";
import { forwardRef, useEffect, useRef } from "react";
import type { EditionPage, Fidelity, SourceRef } from "@/lib/api";
import { fetchAhead } from "@/lib/fetchAhead";
import { FIDELITY_HINT, FIDELITY_LABEL, sourcesIntro, voiceLabel } from "@/lib/words";
import { CloseIcon, ExternalIcon, IconButton } from "@/components/ui";
import { speakerNames, transcript, uniquePages } from "./transcript";
import styles from "./reader.module.css";

interface Props {
  page: EditionPage | null;
  pageNumber: number;
  bookId: string;
  /** The reader URL to come back to from the source viewer. */
  from: string;
  activePanel: string | null;
  debug: boolean;
  /** The "PDF page N" links open the source PDF: only for a person who may see it (the maker, or anyone for the sample). The lines, quotes and marks are for everyone. */
  canSeeSource: boolean;
  onClose: () => void;
}

/** Every mark pairs a sign with a word, so no meaning rests on colour. The signs are those of the frames. */
const MARK_SIGN: Record<Fidelity, string> = { quote: "\u201C\u201D", paraphrase: "\u2248", dramatized: "!", metaphor: "\u2726" };
const FIDELITIES = Object.keys(FIDELITY_LABEL) as Fidelity[];

function Mark({ fidelity }: { fidelity: Fidelity }) {
  return (
    <span className={`${styles.mk} ${styles[`mk_${fidelity}`] ?? ""}`}>
      <span className={styles.mkSign} aria-hidden="true">
        {MARK_SIGN[fidelity] ?? "?"}
      </span>
      {FIDELITY_LABEL[fidelity] ?? fidelity}
    </span>
  );
}

export const SourceDrawer = forwardRef<HTMLHeadingElement, Props>(function SourceDrawer(
  { page, pageNumber, bookId, from, activePanel, debug, canSeeSource, onClose },
  headingRef,
) {
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (!activePanel || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-panel="${CSS.escape(activePanel)}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [activePanel]);

  const sourceHref = (p: number) => `/books/${bookId}/source?page=${p}&from=${encodeURIComponent(from)}`;
  const PageLinks = ({ refs }: { refs: SourceRef[] }) => {
    const pages = uniquePages(refs);
    if (!canSeeSource || !pages.length) return null;
    return (
      <span className={styles.srcLinks}>
        {pages.map((p, i) => (
          <span key={p} className={styles.srcItem}>
            {i > 0 ? (i === pages.length - 1 ? "and " : ", ") : null}
            <Link href={sourceHref(p)} prefetch={fetchAhead(sourceHref(p))} className={styles.srcLink}>
              <ExternalIcon size={16} />
              PDF page {p}
            </Link>
          </span>
        ))}
      </span>
    );
  };

  const panels = page?.status === "accepted" ? transcript(page) : [];
  const names = speakerNames(page);
  const counts = FIDELITIES.map((f) => ({ f, n: panels.reduce((sum, { texts }) => sum + texts.filter((t) => t.fidelity === f).length, 0) }));

  return (
    <div className={styles.drawerInner}>
      <span className={styles.grab} aria-hidden="true" />
      <div className={styles.drawerHead}>
        <div className={styles.banner}>
          <div className={styles.bannerPlate}>
            <span className={styles.bannerNum} aria-hidden="true">
              {String(pageNumber).padStart(2, "0")}
            </span>
            <h2 className={styles.drawerTitle} tabIndex={-1} ref={headingRef}>
              <span className="sr-only">Sources for page {pageNumber}</span>
              <span aria-hidden="true">Sources</span>
            </h2>
          </div>
          <div className={styles.bannerSlash} aria-hidden="true" />
        </div>
        <IconButton label="Close sources" icon={<CloseIcon size={22} />} onClick={onClose} />
      </div>

      <div className={styles.drawerBody}>
        <p className={styles.drawerIntro}>{sourcesIntro(canSeeSource)}</p>

        {!page ? <p className={styles.drawerNote}>Loading…</p> : null}

        {page && page.status !== "accepted" ? (
          <p className={styles.drawerNote}>
            {page.status === "failed" ? "This page could not be drawn, so it has no lettering." : "This page has not been drawn yet."}
          </p>
        ) : null}

        {panels.length > 0 ? (
          <>
            <div className={styles.marks}>
              {FIDELITIES.map((f) => (
                <Mark key={f} fidelity={f} />
              ))}
            </div>
            <p className={styles.drawerCount}>
              On this page: {counts.map(({ f, n }) => `${n} ${FIDELITY_LABEL[f].toLowerCase()}`).join(", ")}.
            </p>
          </>
        ) : null}

        {page && page.claim_details.length > 0 ? (
          <section className={styles.drawerSection}>
            <h3 className={styles.drawerH3}>{page.status === "accepted" ? "What this page conveys" : "What this page was meant to convey"}</h3>
            <ul className={styles.claims}>
              {page.claim_details.map((c) => (
                <li key={c.id}>
                  <p>{c.text}</p>
                  <PageLinks refs={c.source} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {panels.length > 0 ? (
          <section className={styles.drawerSection}>
            <h3 className={styles.drawerH3}>Panel by panel</h3>
            <ol className={styles.panels} ref={listRef}>
              {panels.map(({ panel, number, texts, sources }) => (
                <li key={panel.id} data-panel={panel.id} className={panel.id === activePanel ? styles.panelActive : undefined} aria-current={panel.id === activePanel ? "step" : undefined}>
                  <p className={styles.panelHead}>
                    <span className={styles.panelNum} aria-hidden="true">
                      {number}
                    </span>
                    Panel {number}
                  </p>
                  {texts.length === 0 ? (
                    <p className={styles.noText}>No lettering</p>
                  ) : (
                    <ul className={styles.lines}>
                      {texts.map((t) => (
                        <li key={t.index} className={styles.line}>
                          <span className={styles.lineMeta}>{voiceLabel(t.kind, t.speaker, names)}</span>
                          <span className={t.kind === "sfx" ? styles.lineSfx : styles.lineText}>{t.text}</span>
                          <Mark fidelity={t.fidelity as Fidelity} />
                        </li>
                      ))}
                    </ul>
                  )}
                  <PageLinks refs={sources} />
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {panels.length > 0 ? (
          <details className={styles.legend}>
            <summary>How lines are marked</summary>
            <dl>
              {FIDELITIES.map((f) => (
                <div key={f}>
                  <dt>
                    <Mark fidelity={f} />
                  </dt>
                  <dd>{FIDELITY_HINT[f]}</dd>
                </div>
              ))}
            </dl>
          </details>
        ) : null}

        {debug && page ? (
          <p className={styles.debug}>
            {page.renderer_version ?? "no renderer"}
            <br />
            {page.svg_hash ?? "no svg"}
          </p>
        ) : null}
      </div>
    </div>
  );
});
