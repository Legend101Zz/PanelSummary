"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { SvgPage } from "@/components/SvgPage";
import { usePickUp } from "@/components/shelf/PickedVolume";
import { Stand } from "@/components/shelf/Stand";
import { listBooks, loadPage } from "@/lib/api";
import type { EditionStatus, LibraryBook } from "@/lib/api";
import { useTheme } from "@/lib/useTheme";
import * as I from "@/components/ui/icons";
import {
  Badge,
  BottomBar,
  Burst,
  Button,
  Card,
  ChapterLabel,
  Checkbox,
  Disclosure,
  DropZone,
  DropZoneError,
  EstimatePanel,
  IconButton,
  Mark,
  Meter,
  MomentBand,
  Notice,
  NumberField,
  OfflineBanner,
  PageFrame,
  ResultLine,
  RunCard,
  SegmentedControl,
  Sfx,
  Skeleton,
  Starburst,
  StatusBand,
  StatusLine,
  StepList,
  Switch,
  TextLink,
  ToneStrip,
  Tooltip,
  Wordmark,
  motifs,
  shelfBandExamples,
} from "@/components/ui";
import type { SegmentState, StarburstProps } from "@/components/ui";
import styles from "./gallery.module.css";

// ---- real page art, when a fixture or a run is in the database ---------------------------------

function usePageSvgs(): string[] {
  const [svgs, setSvgs] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const books = await listBooks();
        const withEdition = books.find((b) => b.latest_edition);
        if (!withEdition?.latest_edition) return;
        const out: string[] = [];
        for (let n = 1; n <= 3; n += 1) {
          const p = await loadPage(withEdition.latest_edition.id, n).catch(() => null);
          if (p && p.status === "accepted" && p.svg) out.push(p.svg);
        }
        if (live) setSvgs(out);
      } catch {
        /* no server or no book: plain sheets are shown */
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  return svgs;
}

function Art({ svgs, i }: { svgs: string[]; i: number }) {
  const svg = svgs[i % Math.max(1, svgs.length)];
  if (!svg) {
    // No real page in the database: a plain sheet, labelled. Never fake manga art.
    return (
      <svg viewBox="0 0 100 150" aria-hidden="true">
        <rect width="100" height="150" fill="#fbfaf6" />
        <text x="50" y="78" textAnchor="middle" fontSize="7" fill="#464a4f" fontFamily="sans-serif">
          page art
        </text>
      </svg>
    );
  }
  return <SvgPage svg={svg} decorative />;
}

// ---- strip data --------------------------------------------------------------------------------

const rep = (s: SegmentState, n: number): SegmentState[] => Array.from({ length: n }, () => s);
const FOUR_AT_ONCE: SegmentState[] = [...rep("drawing", 4), ...rep("waiting", 12)];
const STOPPED: SegmentState[] = [...rep("drawn", 5), ...rep("drawing", 3), ...rep("waiting", 8)];
const FINISHED: SegmentState[] = [...rep("drawn", 8), "failed", ...rep("drawn", 3), "failed", ...rep("drawn", 3)];
const ALL_18: SegmentState[] = rep("drawn", 18);
const SIXTY: SegmentState[] = Array.from({ length: 60 }, (_, i) => (i === 11 || i === 18 ? "failed" : i < 27 ? "drawn" : i < 31 ? "drawing" : "waiting"));
const FOUR_PAGES: SegmentState[] = [...rep("drawn", 1), "drawing", "waiting", "failed"];
const ESTIMATE_ROWS = [
  { label: "Manga pages", value: "11 to 18 pages" },
  { label: "Page 1 is ready in", value: "2 to 31 min" },
  { label: "The whole book is ready in", value: "5 to 58 min" },
  { label: "Cost (estimate)", value: "$0.33 to $0.75" },
];

/** Every starburst of the frames (components.md section 23), at its frame size. */
const BURSTS: Array<{ note: string } & StarburstProps> = [
  { note: "SAVED! 120 x 92, 18", text: "SAVED!", colour: "sky", size: 18, width: 120, height: 92 },
  { note: "SNAP! 104 x 64, 20, +8°", text: "SNAP!", colour: "sky", size: 20, width: 104, height: 64, tilt: 8 },
  { note: "HI! 96 x 70, 26", text: "HI!", colour: "sky", size: 26, width: 96, height: 70 },
  { note: "DROP! 250 x 170, 44", text: "DROP!", colour: "sky", size: 44, width: 250, height: 170 },
  { note: "HUH?! 300 x 190, 54, -7°", text: "HUH?!", colour: "sky", size: 54, width: 300, height: 190, tilt: -7 },
  { note: "KRAK! 230 x 150, 42 (phone)", text: "KRAK!", colour: "sky", size: 42, width: 230, height: 150, tilt: -7 },
  { note: "OUT OF INK! 380 x 230, 48, -6°", text: "OUT OF\nINK!", colour: "sky", size: 48, width: 380, height: 230, tilt: -6 },
  { note: "PAGE 1 IS READY! 360 x 210, 36, -5° (sun: only here)", text: "PAGE 1\nIS READY!", colour: "sun", size: 36, width: 360, height: 210, tilt: -5 },
  { note: "no box: grows around the word (21)", text: "DONE!", colour: "sky", size: 21 },
];

/** A long shelf of mock volumes, every state, for the shelf rows and picking up from the last row. Mock ids: no page art. */
const LONG_TITLES = [
  "Four Tales", "Self-Reliance", "The Happy Prince and Other Tales", "On the Duty of Civil Disobedience", "Three Just So Stories",
  "Thirteen Jataka Tales", "The Prince", "Meditations", "The Art of War", "Walden", "Leviathan", "Utopia", "The Republic",
  "A Room of One's Own", "The Souls of Black Folk", "Common Sense", "On Liberty", "The Social Contract", "Candide", "Siddhartha",
  "The Analects", "Tao Te Ching", "The Wealth of Nations", "The Origin of Species", "Frankenstein", "Dracula",
  "The Time Machine", "Flatland", "Beowulf", "The Remarkable and Entirely True Adventures of a Very Long Book Title Indeed",
];
const LONG_STATES: Array<[EditionStatus | null, number, number]> = [
  ["complete", 18, 18], ["drawing", 38, 12], ["cancelled", 56, 13], [null, 0, 0], ["complete", 35, 35], ["completed_with_failures", 8, 6],
  ["failed", 24, 9], ["awaiting_plan_review", 12, 0], ["complete", 61, 61], ["planning", 0, 0],
];
const LONG_SHELF: LibraryBook[] = LONG_TITLES.map((title, i) => {
  const [status, page_total, pages_accepted] = LONG_STATES[i % LONG_STATES.length];
  const unreadable = i === 13;
  return {
    id: `mock${String(i).padStart(20, "0")}`,
    title: unreadable ? "scanned-pages.pdf" : title,
    author: unreadable ? "" : ["Hans Christian Andersen", "Ralph Waldo Emerson", "Oscar Wilde", "Henry David Thoreau", "Rudyard Kipling"][i % 5],
    status: unreadable ? "failed" : "parsed",
    error: null,
    page_count: 100,
    word_count: 20000,
    section_count: 4,
    parser: "pymupdf",
    parse_job_id: null,
    created_at: "2026-12-18T00:00:00Z",
    latest_edition:
      unreadable || status === null
        ? null
        : { id: `mocked${i}`, status, page_total, pages_accepted, provider_stop: status === "failed" ? { code: "PROVIDER_LIMIT" } : null },
  };
});

function LongShelf() {
  const { pickedId, pick, dialog } = usePickUp(LONG_SHELF);
  return (
    <>
      <Stand books={LONG_SHELF} onPick={pick} outId={pickedId} />
      {dialog}
    </>
  );
}

function Section({ n, title, note, children }: { n: number; title: string; note?: string; children: ReactNode }) {
  const id = `h-${title.replace(/\W+/g, "-")}`;
  return (
    <section className={styles.section} aria-labelledby={id}>
      <ChapterLabel number={String(n).padStart(2, "0")} size={24} id={id}>
        {title}
      </ChapterLabel>
      {note ? <p className={styles.note}>{note}</p> : null}
      {children}
    </section>
  );
}

function Cap({ children }: { children: ReactNode }) {
  return <span className={styles.cap}>{children}</span>;
}

export function Gallery() {
  const svgs = usePageSvgs();
  const { pref, setPref, resolved, toggle } = useTheme();
  const [seg, setSeg] = useState("two");
  const [momentKey, setMomentKey] = useState(0);
  const [checked, setChecked] = useState(true);
  const [beats, setBeats] = useState(false);
  const [mode, setMode] = useState("page");

  return (
    <main id="main" className={styles.main}>
      <h1 className={styles.h1}>Components</h1>
      <p className={styles.lede}>
        Every shared component in every state, in the design B look. Development only (a production build answers 404). Switch the theme with the Theme control in section 04. Narrow the window to 390 px to see the phone sizes; the last section also shows a 390 px column. The contract is components/ui/README.md.
      </p>

      <Section n={1} title="Buttons" note="Primary (orange, ink lettering: one per screen), secondary (card), quiet (underlined). md 48, sm 44, lg 56. No hover look; pressed drops the shadow and moves 4 px (3 px small): press and hold one. Off is aria-disabled: dashed, soft ink, no shadow, still focusable, says why in words. Busy: three still dots and a verb; the accessible name keeps the hook phrase.">
        <div className={styles.row}>
          <Button variant="primary" iconStart={<I.BookIcon />}>Start reading</Button>
          <Button iconStart={<I.StopIcon />}>Stop drawing</Button>
          <Button variant="quiet" iconStart={<I.ArrowLeftIcon />}>My shelf</Button>
          <Button variant="danger" iconStart={<I.BinIcon />}>Delete this book</Button>
        </div>
        <div className={styles.row}>
          <Button variant="primary" size="lg" iconStart={<I.PencilIcon />}>Generate manga</Button>
          <Button size="lg">Choose another PDF</Button>
          <Button variant="primary" size="sm" iconStart={<I.RetryIcon />}>Retry failed pages</Button>
          <Button size="sm" iconStart={<I.CloseIcon />}>Cancel</Button>
          <Button size="sm" iconStart={<I.PlusIcon />}>Add a book</Button>
        </div>
        <div className={styles.row}>
          <Button disabled why="Available when page 1 is drawn">Page 1 not drawn yet</Button>
          <Button loading accessibleName="Generate manga: starting">Starting</Button>
          <Button variant="primary" loading accessibleName="Retry failed pages: retrying">Retrying</Button>
          <Button variant="primary" disabled why="Off, because the book is over the limit">Generate manga</Button>
          <Button variant="quiet" disabled>Quiet, off</Button>
          <Button variant="danger" disabled>Danger, off</Button>
        </div>
        <div className={styles.row}>
          <Button href="/upload" variant="secondary" iconEnd={<I.ArrowRightIcon />}>A link that looks like a button</Button>
          <Button href="/upload" variant="primary" fullWidth>Full width</Button>
        </div>
      </Section>

      <Section n={2} title="Badges" note="Status words. Each state has its own icon, word and shape: solid ink, sky fill, sun tint, heavy outline, dashed. Colour is never the only signal.">
        <div className={styles.row}>
          <Badge tone="ink" icon={<I.CheckIcon />}>Finished</Badge>
          <Badge tone="sky" icon={<I.PencilIcon />}>Drawing now</Badge>
          <Badge tone="sun" icon={<I.PauseIcon />}>Stopped</Badge>
          <Badge tone="warn" icon={<I.CloseIcon />}>Couldn’t read PDF</Badge>
          <Badge shape="dashed" icon={<I.NotDrawnIcon />}>Not drawn yet</Badge>
          <Badge icon={<I.GlobeIcon />}>Public</Badge>
          <Badge shape="pill" icon={<I.LockIcon />}>Private</Badge>
          <Badge icon={<I.BookmarkIcon />}>Saved from the feed</Badge>
        </div>
      </Section>

      <Section n={3} title="Links and icon buttons" note="Links are bold ink with a 2 px underline. Nav links fill with ink on the current page. The icon button is 48 x 44 with a 3 px shadow; a pressed toggle fills with ink.">
        <div className={styles.row}>
          <TextLink href="/dev/components">See progress</TextLink>
          <TextLink href="/dev/components" kind="nav" current>My shelf</TextLink>
          <TextLink href="/dev/components" kind="nav">Settings</TextLink>
          <TextLink href="/" kind="back">My shelf</TextLink>
          <TextLink href="/settings" kind="secondary">Settings / About</TextLink>
        </div>
        <div className={styles.row}>
          <IconButton label="Dark theme (off)" icon={<I.MoonIcon />} pressed={false} />
          <IconButton label="Dark theme (on)" icon={<I.MoonFilledIcon />} pressed />
          <IconButton label="Menu" icon={<I.MenuIcon />} expanded={false} />
          <IconButton label="Close" icon={<I.CloseIcon />} />
          <IconButton label="Previous" icon={<I.ChevronLeftIcon />} />
          <IconButton label="Next" icon={<I.ChevronRightIcon />} />
          <IconButton label="Off" icon={<I.CloseIcon />} disabled />
          <IconButton label="Dark theme (live)" pressed={resolved === "dark"} onClick={toggle} icon={resolved === "dark" ? <I.MoonFilledIcon /> : <I.MoonIcon />} />
        </div>
      </Section>

      <Section n={4} title="Choices" note="The switch: sky when on, the knob moves right and turns ink, and the word On or Off sits beside it. Checkbox rows: tap anywhere; checked is an ink box, a sky tint and bold. The segmented control: the chosen option is ink with a tick; an option that cannot be chosen gives its reason.">
        <div className={`${styles.grid} ${styles.g3}`}>
          <div className={styles.stack}>
            <Switch label="Show page beats" checked={beats} onChange={(e) => setBeats(e.target.checked)} />
            <Switch label="Review the plan before drawing" defaultChecked />
            <Switch label="Off, cannot change" disabled />
          </div>
          <ul className={styles.rows}>
            <li><Checkbox label="The Happy Prince" extra="3,210 words" checked={checked} onChange={(e) => setChecked(e.target.checked)} /></li>
            <li><Checkbox label="The Nightingale and the Rose" extra="2,323 words" defaultChecked={false} /></li>
            <li><Checkbox label="Off" disabled /></li>
            <li><Checkbox label="Off, checked" disabled defaultChecked /></li>
          </ul>
          <div className={styles.col}>
            <SegmentedControl name="theme-demo" legend="Theme" value={pref} onChange={setPref} options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }, { value: "system", label: "Use the system setting" }]} />
            <SegmentedControl name="mode-demo" legend="Reading mode" value={mode} onChange={setMode} options={[{ value: "page", label: <><I.PageIcon size={18} />Page</> }, { value: "panels", label: <><I.PanelsIcon size={18} />Panels</> }]} />
            <SegmentedControl
              name="seg-demo"
              legend="Scope"
              value={seg}
              onChange={setSeg}
              options={[
                { value: "all", label: "Whole book", disabledReason: "Over the limit" },
                { value: "two", label: "Two sections" },
                { value: "range", label: "PDF pages" },
              ]}
            />
          </div>
        </div>
      </Section>

      <Section n={5} title="Number field and tooltip" note="A field with the house line. Invalid: a 4 px edge and the reason with an X mark, never colour alone. The tooltip is a tip badge; it shows on hover and on focus (an off button stays focusable, so Tab reaches it).">
        <div className={`${styles.row} ${styles.top}`}>
          <NumberField label="Go to PDF page" defaultValue={3} />
          <NumberField label="From PDF page" defaultValue={80} invalid suffix="to 40" hint="The book has 68 PDF pages." />
          <NumberField label="Off" defaultValue={5} disabled hint="Set by the plan." />
        </div>
        <div className={styles.row} style={{ paddingTop: 40 }}>
          <Tooltip text="Available when page 1 is drawn">
            <Button variant="primary" disabled>Page 1 not drawn yet</Button>
          </Tooltip>
          <Tooltip text="Start reading opens page 1">
            <Button>Tooltip on focus</Button>
          </Tooltip>
        </div>
      </Section>

      <Section n={6} title="Notices" note="One plain box with a 3 px ink line. The icon and the bold first sentence carry the meaning; the tint only helps. needs: warning tint. note: the inverse ink note. info: sky tint. wait: card with a clock. Inside a card a notice runs edge to edge.">
        <div className={`${styles.grid} ${styles.g2}`}>
          <Notice tone="needs" title="MiniMax stopped the run: the plan’s limit was reached.">13 of 56 pages are drawn and kept. Resume when the plan resets.</Notice>
          <Notice tone="note" title="Keep this tab open. Your key draws from this browser." />
          <Notice tone="info" title="Key works: MiniMax-M3 answered." role="status" />
          <Notice tone="wait" title="Testing the key…">Asking MiniMax for one short answer.</Notice>
          <Notice tone="needs" title="Each version of this page failed the page checks." detail={<code>PAGE_CHECK_FAILED: panel 3 overlaps the lettering box</code>}>Retry the page, or leave it out.</Notice>
        </div>
        <div className={styles.row}>
          <Disclosure label="Technical detail">An open disclosure shows its block.</Disclosure>
          <Disclosure label="Technical detail (open)" defaultOpen>Open from the start.</Disclosure>
        </div>
      </Section>

      <Section n={7} title="Bars and steps" note="The bar: a 3 px ink outline, a sky fill with ink stripes. Over the limit it turns peach and the excess is hatched; the words say by how much. Steps: an ink tick, a sky pencil and bold, an empty dashed box; the state words are for screen readers.">
        <div className={`${styles.grid} ${styles.g3}`}>
          <Meter label="Running total" valueText="10,730 of 17,500 words" value={10730} limit={17500} note="6,770 words left under the limit." />
          <Meter label="Running total" valueText="21,000 of 17,500 words" value={21000} limit={17500} note="That is 3,500 words over the limit. Untick a section to go on." />
          <Meter label="Uploading" valueText="62%" fraction={0.62} />
        </div>
        <div className={`${styles.grid} ${styles.g3}`}>
          <div><Cap>run</Cap><StepList steps={[{ label: "Planning the pages" }, { label: "Drawing page 7 of 18" }, { label: "Putting the volume together" }]} current={1} /></div>
          <div><Cap>upload (the current step holds a bar)</Cap><StepList steps={[{ label: "Uploading, 42%", detail: <Meter label="Upload" valueText="42%" fraction={0.42} /> }, { label: "Read the text and find the sections" }, { label: "Open the book" }]} current={0} /></div>
          <div><Cap>all done, numbered</Cap><StepList numbered steps={[{ label: "Reading the book" }, { label: "Planning the pages" }, { label: "Drawing the pages" }]} current={3} /></div>
        </div>
      </Section>

      <Section n={8} title="Tone strip" note="One square per planned page. Ink: drawn. Sky: drawing now (it blinks slowly; still with reduced motion). Outline: planned. Hatched: could not be drawn. Rows of 20 on a narrow container.">
        <div className={styles.col}>
          <Card narrow><Cap>before the plan exists</Cap><ToneStrip segments={[]} indeterminate showSummary /></Card>
          <Card narrow><Cap>4 pages at the same time, 16 pages</Cap><ToneStrip segments={FOUR_AT_ONCE} showSummary /></Card>
          <Card narrow><Cap>4 pages (a tiny book)</Cap><ToneStrip segments={FOUR_PAGES} showSummary /></Card>
          <Card narrow><Cap>16 pages, after Stop drawing</Cap><ToneStrip segments={STOPPED} /></Card>
          <Card narrow><Cap>16 pages finished with 2 missing</Cap><ToneStrip segments={FINISHED} showSummary /></Card>
          <Card narrow><Cap>18 pages, all drawn</Cap><ToneStrip segments={ALL_18} showSummary /></Card>
          <Card narrow><Cap>60 pages</Cap><ToneStrip segments={SIXTY} showSummary /></Card>
        </div>
      </Section>

      <Section n={9} title="Page frames and loading" note="Always 2:3, square corners. Drawn: the art on the page paper. Drawing now: tone on sky soft with speed lines. Not drawn yet: dashed. Could not be drawn: torn, hatched, ?!. A blank cover is the white sheet with a pencil dashed edge; loading is a flat block with a moving sheen, no edge: the two never look alike.">
        <div className={styles.frames}>
          <div className={styles.f120}><Cap>drawn</Cap><PageFrame state="drawn" variant="thumbnail"><Art svgs={svgs} i={0} /></PageFrame></div>
          <div className={styles.f120}><Cap>drawing now</Cap><PageFrame state="drawing" /></div>
          <div className={styles.f120}><Cap>not drawn yet</Cap><PageFrame state="waiting" /></div>
          <div className={styles.f120}><Cap>could not be drawn</Cap><PageFrame state="failed" /></div>
          <div className={styles.f96}><Cap>96 px</Cap><PageFrame state="drawing" /></div>
          <div className={styles.f160}><Cap>cover: drawn</Cap><PageFrame state="drawn" variant="cover"><Art svgs={svgs} i={1} /></PageFrame></div>
          <div className={styles.f160}><Cap>cover: blank</Cap><PageFrame state="blank" variant="cover" /></div>
          <div className={styles.f160}><Cap>loading</Cap><Skeleton shape="cover" /><div style={{ height: 8 }} /><Skeleton shape="line" /><div style={{ height: 8 }} /><Skeleton shape="line" width="60%" /></div>
        </div>
      </Section>

      <Section n={10} title="Status band" note="The band under a cover, 160 px wide, 14 px words: solid ink (drawn), a striped bar (progress), heavy outline on the warning tint (needs you), dashed (not started or stopped), sun section tint (plan to review).">
        <div className={styles.bands}>
          {shelfBandExamples().map((b) => (
            <div key={b.key} className={styles.band}>
              <Cap>{b.key}</Cap>
              <StatusBand family={b.family} text={b.text} fraction={b.fraction} />
            </div>
          ))}
          <div className={styles.band}>
            <Cap>plan_review</Cap>
            <StatusBand family="review" text="Plan ready to review" />
          </div>
        </div>
      </Section>

      <Section n={11} title="Estimate" note="Always a range, always an estimate, never a bill. With tab it is the design B estimate block; without it, it sits in a card.">
        <div className={`${styles.grid} ${styles.g2}`}>
          <EstimatePanel tab="Estimate" rows={ESTIMATE_ROWS} basis="Estimates, not a bill." detail="The estimate comes from measured runs of the same models. Real time depends on how busy MiniMax is." />
          <Card className={styles.cell}>
            <EstimatePanel rows={ESTIMATE_ROWS} basis="Estimate at MiniMax-M3 rates, not a bill. This book is inside the limit of 75 PDF pages and 17,500 words." />
          </Card>
        </div>
      </Section>

      <Section n={12} title="Run card" note="A layout shell with slots: a panel with a kicker and a Dela headline. The book page decides what goes in each slot.">
        <div className={`${styles.grid} ${styles.g2}`}>
          <RunCard
            eyebrow="Parsed, not drawn yet"
            headline="Before you start"
            strip={<EstimatePanel rows={ESTIMATE_ROWS} basis="Estimate at MiniMax-M3 rates, not a bill." />}
            actions={<Button variant="primary" iconStart={<I.PencilIcon />}>Generate manga</Button>}
            notes="MiniMax reads the book's text and plans the pages; PanelSummary draws them."
          />
          <RunCard
            eyebrow="Drawing, before page 1"
            headline="Drawing pages 1, 2, 3 and 4 of 16"
            steps={<StepList steps={[{ label: "Reading the book" }, { label: "Planning the pages" }, { label: "Drawing the pages" }]} current={2} />}
            strip={<ToneStrip segments={FOUR_AT_ONCE} />}
            time="0 pages drawn of 16 · Running for 3 min 12 s. Page 1 comes first. This page updates itself."
            actions={<><Button variant="primary" disabled why="Available when page 1 is drawn">Page 1 not drawn yet</Button><Button iconStart={<I.StopIcon />}>Stop drawing</Button></>}
          />
          <RunCard
            eyebrow="Complete"
            headline="All 18 pages are drawn"
            strip={<div className={`${styles.grid} ${styles.g2}`}><ResultLine title="Took 7 min 08 s" actual={428} low={300} high={3480} actualLabel="7 min 08 s" lowLabel="5 min" highLabel="58 min" note="The sky band is the estimate from before the run." /><ResultLine title="About $0.46, not a bill" actual={0.46} low={0.33} high={0.75} actualLabel="$0.46" lowLabel="$0.33" highLabel="$0.75" /></div>}
            actions={<Button variant="primary" iconStart={<I.BookIcon />}>Start reading</Button>}
          />
          <RunCard
            eyebrow="Completed with failures"
            headline="Finished, but 2 pages are missing"
            notice={<Notice tone="needs" inCard title="16 of 18 pages are drawn. 2 pages could not be drawn.">Pages 9 and 14 are missing.</Notice>}
            strip={<ToneStrip segments={FINISHED} />}
            actions={<><Button variant="primary" iconStart={<I.BookIcon />}>Start reading</Button><Button iconStart={<I.RetryIcon />}>Retry failed pages</Button></>}
            notes="The pages that are drawn stay as they are."
          />
          <RunCard
            eyebrow="Over the limit"
            headline="This book is too large to draw"
            notice={<Notice tone="needs" inCard title="This book has 150 PDF pages. PanelSummary can adapt books up to 75 PDF pages in one run.">You can still read the PDF here. Longer books are planned for a later version.</Notice>}
            actions={<><Button disabled why="Off, because the book is over the limit">Generate manga</Button><Button variant="primary" href="/upload">Add a shorter book</Button><TextLink href="/">Back to your shelf</TextLink></>}
          />
          <div className={styles.col}>
            <Cap>result lines (actual at 2% and 98%)</Cap>
            <ResultLine title="Took 6 min 04 s" actual={304} low={300} high={3480} actualLabel="6 min 04 s" lowLabel="5 min" highLabel="58 min" />
            <ResultLine title="About $0.74, not a bill" actual={0.74} low={0.33} high={0.75} actualLabel="$0.74" lowLabel="$0.33" highLabel="$0.75" />
          </div>
        </div>
      </Section>

      <Section n={13} title="The page 1 moment" note="Sun yellow, used once: PAGE 1 IS READY! pops once (240 ms; a fade with reduced motion), the orange button sits under it, then the line (a polite live region). Press Replay.">
        <div className={styles.col}>
          <MomentBand key={momentKey} actions={<Button variant="primary" size="lg" iconStart={<I.BookIcon />}>Read it now</Button>}>
            Page 1 is ready. Read it now while the rest is drawn.
          </MomentBand>
          <div className={styles.row}><Button size="sm" iconStart={<I.RetryIcon />} onClick={() => setMomentKey((k) => k + 1)}>Replay</Button></div>
        </div>
      </Section>

      <Section n={14} title="Drop zone" note="A dashed edge on screen tone with faint speed lines; the orange Choose a PDF. Drag a file over the idle zone: the edge turns solid, sky fill, it lifts and shouts DROP!. A real file input is inside.">
        <div className={`${styles.grid} ${styles.g2}`}>
          <div><Cap>idle (drag a file over it)</Cap><DropZone onFile={() => undefined} title="Add a PDF" subtitle="From your files. You can also drop one here." /></div>
          <div className={styles.col}>
            <div><Cap>error</Cap><DropZone onFile={() => undefined} error={<DropZoneError title="This file is not a PDF" what="story-notes.docx is a Word file." todo="Save it as a PDF, then add it again." />} /></div>
            <div><Cap>error with Try again</Cap><DropZone onFile={() => undefined} error={<DropZoneError title="We couldn’t add this PDF" what="The server answered 502." todo="Try again in a moment." />} errorActions={<Button variant="primary" iconStart={<I.RetryIcon />}>Try again</Button>} /></div>
            <div><Cap>off</Cap><DropZone onFile={() => undefined} disabled /></div>
          </div>
        </div>
      </Section>

      <Section n={15} title="SFX lettering" note="Dela Gothic One, ink, skewed, a hard sky shadow. It marks a moment and never sits on a page or on body text. Always hidden from screen readers.">
        <div className={`${styles.row} ${styles.sfxRow}`}>
          <Sfx text="FWOOSH" size={16} />
          <Sfx text="FWOOSH" size={22} />
          <Sfx text="FLIP FLIP" size={30} tilt={-5} />
          <Sfx text="?!" size={48} />
          <Sfx text="FWOOSH" size={48} tilt={-6} />
          <Sfx text="FIN" size={104} tilt={-6} />
        </div>
      </Section>

      <Section n={16} title="Starbursts and speed lines" note="An ink edge, a sky fill (sun only for PAGE 1 IS READY!) and fixed-ink lettering in both themes. Decoration: the caller adds a hidden status line. Speed lines sit behind things, only for moments.">
        <div className={styles.bursts}>
          {BURSTS.map(({ note, ...b }) => (
            <div key={note} className={styles.burstCell}>
              <Starburst {...b} />
              <Cap>{note}</Cap>
            </div>
          ))}
        </div>
        <div className={styles.row}>
          <div className={styles.burstBox}>
            <Burst size={640} />
            <span className={styles.burstWord}>Burst, 640 px, behind the words</span>
          </div>
          <div className={`${styles.swatch} ${motifs.tone}`}><Cap>motifs.tone</Cap></div>
          <div className={`${styles.swatch} ${motifs.hatch}`}><Cap>motifs.hatch</Cap></div>
          <div className={styles.swatch}><span className={`${motifs.burst} ${styles.swatchBurst}`} aria-hidden="true" /><Cap>motifs.burst</Cap></div>
        </div>
      </Section>

      <Section n={17} title="Chapter labels" note="The slashed section label: the Anton number and the Dela title on an ink plate, a sky slash beside it. 24 style sheet, 22 desktop app, 20 dialog, 18 phone, 16 phone loading.">
        <div className={styles.col}>
          <ChapterLabel number="01" size={24} as="h3">Made by you</ChapterLabel>
          <ChapterLabel number="05" size={22} as="h3">Model and key</ChapterLabel>
          <ChapterLabel number="↗" size={20} as="h3">Share</ChapterLabel>
          <ChapterLabel number="18" size={18} as="h3">Pages</ChapterLabel>
          <ChapterLabel size={16} as="h3">No number</ChapterLabel>
        </div>
      </Section>

      <Section n={18} title="Mark and wordmark" note="A page cut into three panels by one slanted gutter; the first panel is orange (the logo, not an action). PANEL knocked out of a tilted ink block, SUMMARY in Dela. Works down to 16 px.">
        <div className={styles.row}>
          <Mark size={96} />
          <Mark size={56} />
          <Mark size={36} />
          <Mark size={24} />
          <Mark size={16} />
        </div>
        <div className={`${styles.row} ${styles.scrollX}`}>
          <span className={styles.lockup}><Mark size={64} /><Wordmark size={40} /></span>
          <span className={styles.lockup}><Mark size={32} /><Wordmark /></span>
          <span className={styles.lockup}><Mark size={26} /><Wordmark size={12} /></span>
        </div>
      </Section>

      <Section n={19} title="Bottom bar, offline band, status lines">
        <div className={styles.preview}>
          <BottomBar narrowOnly={false} reserveSpace={false}><Button variant="primary" size="lg" fullWidth iconStart={<I.PencilIcon />}>Generate manga</Button></BottomBar>
        </div>
        <div className={styles.col} style={{ marginTop: 16 }}>
          <OfflineBanner />
          <StatusLine>Drawing page 7 of 16. Page 1 is ready.</StatusLine>
          <StatusLine tone="wait">Waiting for MiniMax to answer.</StatusLine>
          <StatusLine tone="needs">2 pages could not be drawn.</StatusLine>
        </div>
      </Section>

      <Section n={20} title="Icons" note="The design B icons: a 24 grid, a 2.4 line, round caps, drawn in currentColor. Icons with no design B twin keep the v0.2 20 grid.">
        <div className={styles.icons}>
          {Object.entries(I)
            .filter(([n]) => n.endsWith("Icon") || n === "PanelMark")
            .map(([name, Cmp]) => {
              const C = Cmp as (p: object) => ReactNode;
              return (
                <div key={name} className={styles.icon}>
                  {C({ size: 24 })}
                  <span>{name}</span>
                </div>
              );
            })}
        </div>
      </Section>

      <Section n={21} title="A long shelf" note="30 mock volumes in every state, on as many planks as they need. Pick one up from the last row: the cover lands in the middle of the screen, Esc puts it back. Mock ids have no page art, so the covers show the blank sheet. Never press Resume drawing on a real book while checking: it starts a paid run (here it only fails: the edition ids are mock).">
        <LongShelf />
      </Section>

      <Section n={22} title="At phone width" note="A 390 px column. Media queries follow the window, so narrow the window too; container sizes (the tone strip) follow this column.">
        <div className={styles.phone}>
          <ChapterLabel number="01" size={18} as="h3">Made by you</ChapterLabel>
          <div className={styles.row}>
            <Badge tone="sky" icon={<I.PencilIcon />}>Drawing now</Badge>
            <Badge tone="ink" icon={<I.CheckIcon />}>Finished</Badge>
          </div>
          <Button variant="primary" size="lg" fullWidth iconStart={<I.BookIcon />}>Start reading</Button>
          <Button fullWidth iconStart={<I.RetryIcon />}>Retry failed pages</Button>
          <Notice tone="needs" title="16 of 18 pages are drawn. 2 pages could not be drawn.">Pages 9 and 14 are missing.</Notice>
          <Switch label="Show page beats" defaultChecked />
          <ToneStrip segments={SIXTY} showSummary />
          <StepList steps={[{ label: "Planning the pages" }, { label: "Drawing page 7 of 18" }, { label: "Putting the volume together" }]} current={1} />
          <div className={styles.phoneFrames}>
            <PageFrame state="drawn"><Art svgs={svgs} i={2} /></PageFrame>
            <PageFrame state="drawing" />
            <PageFrame state="failed" />
          </div>
          <Starburst text="SNAP!" colour="sky" size={20} width={104} height={64} tilt={8} />
        </div>
      </Section>
    </main>
  );
}
