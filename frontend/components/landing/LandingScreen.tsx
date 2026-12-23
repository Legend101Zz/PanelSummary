"use client";

import Link from "next/link";
import { isMember, makingKnown, useMe } from "@/lib/me";
import { useSignIn } from "@/components/account/SignInProvider";
import { useFree } from "@/components/book/useFree";
import { Button, PageFrame, PersonIcon, Skeleton, TextLink, cx } from "@/components/ui";
import { CoverSvg } from "@/components/CoverArt";
import { SvgPage } from "@/components/SvgPage";
import { OfflineGate } from "@/components/shelf/OfflineGate";
import { UploadPanel, UploadPanelRoom, lostUpload } from "@/components/shelf/UploadPanel";
import { useSample } from "@/components/shelf/useSample";
import { makeView } from "@/components/shelf/views";
import { useServerStatus } from "@/components/shelf/useServerStatus";
import { useUploadFlow, type UploadFlow } from "@/components/shelf/useUploadFlow";
import { samplePdfPageUrl } from "@/lib/api";
import { ANDERSEN_SAMPLE_ID } from "@/components/shelf/sampleFacts";
import { type LimitValues, FALLBACK_LIMITS, FIDELITY_LABEL, GITHUB_URL, NEW_MANGA_PUBLIC, PRIVACY_LINK, SIGN_IN, UPLOAD_TOLD, VISITOR, makeLater, plural, sampleLandingSentence, usedUpLine, voiceLabel } from "@/lib/words";
import styles from "./landing.module.css";

/** A closed book (the frames use it on "Read a sample"; the upload arrow belongs to adding a file). Same 20 px grid and stroke as the shared icons. */
function BookIcon() {
  return (
    <svg width={20} height={20} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 3.5h9.5a1.5 1.5 0 0 1 1.5 1.5v11H5.5A1.5 1.5 0 0 1 4 14.5v-11zM4 14.5A1.5 1.5 0 0 1 5.5 13H15" />
    </svg>
  );
}

const HOW = ["You add the PDF.", "A language model reads the text and writes a plan for each page.", "PanelSummary's own code draws each page."];

/** /welcome: the landing. The first screen says what this is, holds the working drop zone, and shows the proof. */
export function LandingScreen() {
  const { status, refresh } = useServerStatus();
  const limits = status?.limits;
  const flow = useUploadFlow(limits?.max_pdf_size_mb);
  const sample = useSample();
  const proof = sample.preview?.proof ?? null;
  const thumbs = sample.preview?.thumbs ?? [];
  const hero = sample.preview?.hero ?? null;
  const lim = limits ?? FALLBACK_LIMITS;

  const panelBox = proof ? proof.panel.bbox : null;
  const lines = proof ? proof.texts : [];

  return (
    <main id="main" className={styles.main}>
      {status === null || (flow.phase.kind === "error" && flow.phase.offline) ? <OfflineGate onRetry={() => { flow.reset(); refresh(); }} more={lostUpload(flow.phase)} /> : null}
      <section className={styles.first} aria-labelledby="land-h">
        <h1 id="land-h" className={styles.h1}>
          Your book&apos;s PDF, drawn as a manga
        </h1>
        <div className={styles.firstGrid}>
          <div className={styles.action}>
            <p className={styles.sub}>A language model reads your book and plans each page. PanelSummary&apos;s own code draws the pages.</p>
            <MakeArea flow={flow} limits={limits} />
            <SampleButton sample={sample} />
            {sample.error ? <p className={styles.small}>{sample.error}</p> : null}
          </div>

          {hero ? (
            <figure className={styles.hero}>
              <div className={styles.heroPage}>
                <SvgPage svg={hero.svg} decorative />
              </div>
              <figcaption className={styles.cap}>
                Manga page {hero.page} of the sample, {sample.title}
              </figcaption>
            </figure>
          ) : sample.preview === undefined ? (
            // while the sample's preview is on its way the hero's place is held (a framed page of the same shape and a caption of the same
            // length, nothing readable), so the proof does not jump from the second column to the third when the page arrives
            <figure className={styles.hero} aria-hidden="true" data-reserve="hero">
              <div className={styles.heroPage}>
                <Skeleton shape="block" className={styles.heroFill} />
              </div>
              <figcaption className={styles.cap} style={{ visibility: "hidden" }}>
                Manga page 00 of the sample, {sample.title}
              </figcaption>
            </figure>
          ) : null}

          <figure className={styles.proof}>
            {proof && panelBox && sample.svg ? (
              <>
                <figcaption className={styles.proofHead}>Each line says where it comes from</figcaption>
                <div className={styles.proofRow}>
                  <div className={styles.panel} style={{ aspectRatio: `${panelBox.w + 20} / ${panelBox.h + 20}` }}>
                    <SvgPage
                      svg={sample.svg}
                      decorative
                      onReady={(root) => root.setAttribute("viewBox", `${panelBox.x - 10} ${panelBox.y - 10} ${panelBox.w + 20} ${panelBox.h + 20}`)}
                    />
                  </div>
                  <ul className={styles.lines}>
                    {lines.map((t) => (
                      <li key={`${t.panel}-${t.index}`}>
                        <span className={styles.meta}>
                          {voiceLabel(t.kind, t.speaker ?? undefined, proof.speakers)} · {FIDELITY_LABEL[t.fidelity]}
                        </span>
                        <span>{t.text}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                {/* the leader: a drawn line from the panel to the PDF page it comes from (decorative; the link says it in words) */}
                <svg className={styles.leader} viewBox="0 0 100 48" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                  <path d="M10 0 C 10 32, 38 14, 40 48" fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                </svg>
                <div className={styles.pdfCol}>
                  <p className={styles.from}>
                    Comes from{" "}
                    {proof.source_pdf_pages.map((p, i) => (
                      <span key={p}>
                        {i > 0 ? (i === proof.source_pdf_pages.length - 1 ? " and " : ", ") : ""}
                        {/* the PDF viewer needs the book, so this installs the sample first (idempotent), only on this click */}
                        {sample.mode === "none" ? (
                          <span>PDF page {p}</span>
                        ) : sample.hrefFor({ source: p }) ? (
                          <Link className={styles.linkButton} href={sample.hrefFor({ source: p })!}>
                            PDF page {p}
                          </Link>
                        ) : (
                          <button type="button" className={styles.linkButton} disabled={sample.opening} onClick={() => sample.open({ source: p })}>
                            PDF page {p}
                          </button>
                        )}
                      </span>
                    ))}
                  </p>
                  <div className={styles.pdf}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={samplePdfPageUrl(ANDERSEN_SAMPLE_ID, proof.source_pdf_pages[0] ?? 1)} alt={`PDF page ${proof.source_pdf_pages[0] ?? 1} of ${sample.title}, the page this panel comes from`} />
                  </div>
                  <p className={styles.cap}>
                    Manga page {proof.page}, panel {proof.panel.order + 1}, and the PDF page it comes from.
                  </p>
                </div>
              </>
            ) : (
              <p className={styles.small}>{sample.preview === null ? "The sample could not be loaded." : "Loading the proof from the sample."}</p>
            )}
          </figure>
        </div>
      </section>

      <Section title="How it works">
        <ol className={styles.list}>
          {HOW.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
      </Section>

      <Section title="The facts">
        <ul className={styles.list}>
          <li>No image-generation model: code draws every page.</li>
          <li>Each panel links to the PDF pages it comes from, and each line says if it is quoted, paraphrased or dramatized.</li>
          <li>You see the estimated pages and time before you start.</li>
          <li>{UPLOAD_TOLD.sent}</li>
          <li>
            {UPLOAD_TOLD.kept}
            {/* on a line of its own, as on the upload page: inside the text the tall link would push the lines apart */}
            <div>
              <TextLink href="/privacy">{PRIVACY_LINK}</TextLink>
            </div>
          </li>
          <li>
            The code is on{" "}
            <TextLink href={GITHUB_URL} rel="noopener noreferrer">
              GitHub
            </TextLink>
            .
          </li>
        </ul>
      </Section>

      <Section title="The sample">
        <p className={styles.body}>
          {sampleLandingSentence(sample.title, sample.book.sections, sample.book.pdfPages, sample.facts)} A first draft.
        </p>
        {thumbs.length ? (
          <ul className={styles.thumbs}>
            {thumbs.map((t) => (
              <li key={t.page}>
                {sample.mode === "none" ? (
                  <span className={styles.thumbStill}>
                    <PageFrame state="drawn" variant="thumbnail">
                      <CoverSvg svg={t.svg} />
                    </PageFrame>
                    <span>Manga page {t.page}</span>
                  </span>
                ) : sample.hrefFor({ page: t.page }) ? (
                  <Link className={styles.thumb} href={sample.hrefFor({ page: t.page })!}>
                    <PageFrame state="drawn" variant="thumbnail">
                      <CoverSvg svg={t.svg} />
                    </PageFrame>
                    <span>Manga page {t.page}</span>
                  </Link>
                ) : (
                  <button type="button" className={styles.thumb} disabled={sample.opening} onClick={() => sample.open({ page: t.page })}>
                    <PageFrame state="drawn" variant="thumbnail">
                      <CoverSvg svg={t.svg} />
                    </PageFrame>
                    <span>Manga page {t.page}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </Section>

      <Section title="The limits">
        <p className={styles.body}>
          Born-digital PDFs with selectable text, in English, up to {lim.max_pdf_size_mb} MB, {plural(lim.max_pdf_pages, "PDF page")} and {lim.max_source_words.toLocaleString("en-US")} words. A scanned book does not work. Version 0.2 lets you choose sections of a longer book.
        </p>
      </Section>
    </main>
  );
}

type Sample = ReturnType<typeof useSample>;

/**
 * "Read a sample". For the site owner it installs the sample (a POST, as before). For everyone else it is a link to the public
 * copy's reader, and when there is no copy there is no control at all: never a button that could send a POST.
 */
export function SampleButton({ sample }: { sample: Sample }) {
  // while we ask who this is, the place is an empty box with nothing in it. The stylesheet gives it the button's height (a medium button is
  // 48 px) for the remembered maker view. A guest or a member gets a "Read a sample" link only when there is a public copy, which the view
  // cannot know, so for them the box takes room only while that request says there may be one: for every view while GET /samples has not
  // answered, and while /auth/me is asking once it gave a public copy (the held class, sampleRoomHeld: the size comes from the request).
  if (sample.mode === "none") {
    return sample.asking || sample.held ? <div aria-hidden="true" className={cx(styles.sampleRoom, sample.held && styles.sampleHeld)} data-reserve="sample" /> : null;
  }
  const href = sample.hrefFor();
  return (
    <div>
      {href ? (
        <Button variant="secondary" size="md" href={href} iconStart={<BookIcon />}>
          Read a sample
        </Button>
      ) : (
        <Button variant="secondary" size="md" loading={sample.opening} accessibleName={sample.opening ? "Read a sample: opening" : undefined} onClick={() => sample.open()} iconStart={<BookIcon />}>
          {sample.opening ? "Opening" : "Read a sample"}
        </Button>
      )}
    </div>
  );
}

/**
 * The drop zone belongs to the person who can make manga (the same cases as /upload); with no free page left it does not promise to draw what is
 * dropped. A guest who may make manga once signed in gets the line and a sign-in button, anyone else the line that making is closed (or opens soon). While we do not know who this is, the place is an empty,
 * hidden room with no control.
 */
export function MakeArea({ flow, limits }: { flow: UploadFlow; limits?: LimitValues }) {
  const me = useMe();
  const view = makeView(me);
  const signIn = useSignIn();
  const { state: free } = useFree(view === "maker" && isMember(me), false);
  if (view === "maker") {
    return (
      <>
        <UploadPanel flow={flow} limits={limits} sentence={free?.left === 0 ? usedUpLine(free.limit) : undefined} />
        {/* what a member reads on /upload too, before they choose a PDF; what is sent and what is kept stand under "The facts" */}
        {isMember(me) && me.user?.default_visibility !== "private" ? <p className={styles.small}>{NEW_MANGA_PUBLIC}</p> : null}
      </>
    );
  }
  if (view === "sign-in") {
    return (
      <div className={styles.makeLine}>
        <p className={styles.body}>{VISITOR.signInToMake}</p>
        <Button variant="primary" size="lg" iconStart={<PersonIcon size={20} />} onClick={(e) => signIn.open(e.currentTarget)}>
          {SIGN_IN.railButton}
        </Button>
      </div>
    );
  }
  // a guest's line has the height of their sign-in block: that is the room this place held while we asked, and the page under it stays where it is
  if (view === "soon") return <p className={cx(styles.body, !me.user && styles.guestLine)}>{makeLater(makingKnown(me)).title}</p>;
  // while the answer is on its way the place is one box with nothing in it (no control, no word, hidden from a screen reader). The
  // stylesheet sizes it for the view this browser last saw: the guest's sign-in block, the member's line, or the maker's panel room
  // (shown inside). That is space only: what is drawn here still waits for the answer. When the server did not answer, no panel is
  // coming and the place stays a line.
  if (me.status === "loading") {
    return (
      <div className={styles.makeRoom} data-reserve="make" aria-hidden="true">
        <div className={styles.makeRoomZone} aria-hidden="true">
          <UploadPanelRoom limits={limits} />
        </div>
      </div>
    );
  }
  return <div aria-hidden="true" className={styles.makeLine} />;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const id = `s-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h2 id={id} className={styles.h2}>
        {title}
      </h2>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}
