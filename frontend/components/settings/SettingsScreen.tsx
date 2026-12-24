"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { FocusEvent, ReactNode } from "react";
import { Badge, Button, ChapterLabel, CheckIcon, ExternalIcon, ProblemIcon, RadioList, RetryIcon, Switch, cx } from "@/components/ui";
import { isSiteOwner, mayUseOwnKey, useMe } from "@/lib/me";
import { WatchIntro } from "@/components/intro/WatchIntro";
import { OfflineGate } from "@/components/shelf/OfflineGate";
import { useServerStatus } from "@/components/shelf/useServerStatus";
import { FEATURES } from "@/lib/features";
import { fetchAhead } from "@/lib/fetchAhead";
import type { Features } from "@/lib/features";
import { READER_MODE_PREF, readReviewPlan, resolveReaderMode, writeReviewPlan } from "@/lib/prefs";
import type { ReaderMode } from "@/lib/prefs";
import { readPreference, savePreference } from "@/lib/position";
import type { ThemePref } from "@/lib/theme";
import { useTheme } from "@/lib/useTheme";
import { APP_VERSION } from "@/lib/version";
import {
  GITHUB_URL,
  NOT_AVAILABLE,
  PRIVACY_LINK,
  REPLAY_WORKER_LINE,
  REPORTS,
  REVIEW_PLAN_NOTE,
  SETTINGS_BROWSER_ONLY,
  SETTINGS_COST,
  SETTINGS_CREDITS,
  SETTINGS_DATA,
  SETTINGS_LEAVES,
  SETTINGS_MODELS_NOTE,
  SETTINGS_READING_LEGEND,
  SETTINGS_READING_PANELS,
  SETTINGS_READING_WHOLE,
  SETTINGS_SET_NOTE,
  SETTINGS_THEME_LEGEND,
  SETTINGS_THEME_NOTE,
  STEP_NAMES,
  aboutHeading,
  limitsSettingsLine,
  settingSaved,
  settingsLede,
  settingsVersion,
  thinkingSent,
} from "@/lib/words";
import { AccountPanel } from "./AccountPanel";
import { useKeyLeft } from "./KeyLeft";
import { ModelPanel } from "./ModelPanel";
import { PrivacyPanel } from "./PrivacyPanel";
import { LetGo } from "./RemoveKey";
import { ReportsPanel } from "./ReportsPanel";
import { SettingsSkeleton } from "./SettingsSkeleton";
import { Saved } from "./Saved";
import { shownChapters, showsServerFacts } from "./chapters";
import type { SettingsChapterId } from "./chapters";
import { useReports } from "./useReports";
import styles from "./settings.module.css";

/** Light, Dark, then the system setting: the order of the frames. */
const THEME_OPTIONS: { value: ThemePref; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Use the system setting" },
];

const READING_OPTIONS: { value: ReaderMode; label: string }[] = [
  { value: "page", label: SETTINGS_READING_WHOLE },
  { value: "panel", label: SETTINGS_READING_PANELS },
];

/** The chapters that have something in them today. Who is shown which is for chapters.ts to say. */
const BUILT: readonly SettingsChapterId[] = ["reading", "look", "privacy", "drawing", "model", "account", "about", "reports"];

function Sub({ title, children }: { title: string; children: ReactNode }) {
  const id = `sub-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section className={styles.sub} aria-labelledby={id}>
      <h3 id={id} className={styles.subTitle}>
        {title}
      </h3>
      {children}
    </section>
  );
}

function Fact({ label, ok, yes, no }: { label: string; ok: boolean; yes: string; no: string }) {
  return (
    <div className={styles.fact}>
      <dt>{label}</dt>
      <dd>
        {ok ? <CheckIcon size={16} /> : <ProblemIcon size={16} />}
        {ok ? yes : no}
      </dd>
    </div>
  );
}

/** The focus ring reaches 6 px out (3 px line, 3 px offset). A link that takes focus in the scrolling strip is brought in with that and 1 px more, so the strip never cuts its ring (scroll positions are whole pixels). */
const RING = 7;
function keepRingInView(e: FocusEvent<HTMLOListElement>) {
  const list = e.currentTarget;
  const link = e.target as HTMLElement;
  if (list.scrollWidth <= list.clientWidth) return;
  const l = list.getBoundingClientRect();
  const r = link.getBoundingClientRect();
  const left = l.left + list.clientLeft;
  const right = left + list.clientWidth;
  if (r.left - RING < left) list.scrollLeft -= left - (r.left - RING);
  else if (r.right + RING > right) list.scrollLeft += r.right + RING - right;
}

export function SettingsScreen({ features = FEATURES }: { features?: Features }) {
  const { status, refresh } = useServerStatus();
  const { pref, setPref } = useTheme();
  const me = useMe();
  // Offline means we do not know who this is: nobody is shown as signed in (the rail foot does the same).
  const user = me.status === "ready" ? me.user : null;
  // The plan review choice is per viewer (localStorage). Until the viewer chooses, the server default decides.
  const [review, setReview] = useState<boolean | null>(null);
  // How the reader opens (localStorage, the reader's own key). Null until the page is in the browser: the default depends on the width.
  const [mode, setMode] = useState<ReaderMode | null>(null);
  const [saved, setSaved] = useState<{ reading: string; look: string; drawing: string }>({ reading: "", look: "", drawing: "" });
  useEffect(() => {
    setReview(readReviewPlan());
    setMode(resolveReaderMode(readPreference(READER_MODE_PREF), window.innerWidth));
  }, []);
  const reviewOn = review ?? status?.plan_review_default ?? false;
  const say = (chapter: keyof typeof saved, what: string) => setSaved((s) => ({ ...s, [chapter]: settingSaved(what) }));

  // the Drawing chapter is the maker's: nobody is offered it while we do not know who this is
  const canMake = me.status === "ready" && me.canMake;
  const ownKey = mayUseOwnKey(me);
  const keyLeft = useKeyLeft(user && !ownKey ? user.id : null);
  // the key panel held a key of somebody who is not signed in here any more: said until the page is left, whoever is here now
  const [letGo, setLetGo] = useState<{ typed: boolean } | null>(null);
  const onLetGo = useCallback((typed: boolean) => setLetGo({ typed }), []);
  const chapters = shownChapters(features, BUILT, { user, canMake, ownKey, keyLeft: keyLeft !== null, keyLetGo: letGo !== null });
  // the server's own facts, costs included, are the owner role's; for anyone else the Drawing chapter is the plan-review choice alone
  const serverFacts = showsServerFacts({ user, canMake });

  const reported = useReports(features.accounts && isSiteOwner({ user }), () => void me.refresh());
  const openReports = reported.reports?.filter((r) => r.open).length ?? 0;

  const panels: Record<string, ReactNode> = {
    reading: (
      <>
        <RadioList
          legend={SETTINGS_READING_LEGEND}
          name="layout"
          options={READING_OPTIONS}
          value={mode}
          onChange={(m) => {
            setMode(m);
            savePreference(READER_MODE_PREF, m);
            say("reading", READING_OPTIONS.find((o) => o.value === m)?.label ?? m);
          }}
        />
        <p className={styles.hint}>{SETTINGS_BROWSER_ONLY}</p>
        <Saved text={saved.reading} />
      </>
    ),
    look: (
      <>
        <RadioList
          legend={SETTINGS_THEME_LEGEND}
          name="theme"
          options={THEME_OPTIONS}
          value={pref}
          onChange={(p) => {
            setPref(p);
            say("look", THEME_OPTIONS.find((o) => o.value === p)?.label ?? p);
          }}
        />
        <p className={styles.hint}>{SETTINGS_THEME_NOTE}</p>
        <Saved text={saved.look} />
      </>
    ),
    privacy: user ? <PrivacyPanel key={user.id} user={user} refresh={me.refresh} /> : null,
    account: <AccountPanel me={me} />,
    model: (
      <LetGo.Provider value={onLetGo}>
        <ModelPanel keyLeft={keyLeft} letGo={letGo} />
      </LetGo.Provider>
    ),
    reports: user ? <ReportsPanel {...reported} handle={user.handle} /> : null,
    drawing: (
      <>
        <Switch
          label="Review the plan before drawing"
          checked={reviewOn}
          onChange={(e) => {
            setReview(e.target.checked);
            writeReviewPlan(e.target.checked);
            say("drawing", `Review the plan before drawing, ${e.target.checked ? "on" : "off"}`);
          }}
        />
        <p className={styles.hint}>{REVIEW_PLAN_NOTE}</p>
        <p className={styles.hint}>{SETTINGS_BROWSER_ONLY}</p>
        <Saved text={saved.drawing} />

        {serverFacts ? (
          <>
            <Sub title="Server status">
              {status === undefined ? <p className={styles.hint}>Checking the server</p> : null}
              {status === null ? (
                <dl className={styles.facts}>
                  <Fact label="PanelSummary server" ok={false} yes="" no="Not reachable" />
                </dl>
              ) : status ? (
                <dl className={styles.facts}>
                  <Fact label="PanelSummary server" ok yes="Reachable" no="" />
                  {/* the runner and the worker are the site owner's to see: the answer for anyone else does not carry them */}
                  {status.runner ? <Fact label="Job runner" ok={status.runner.running} yes="Running" no="Not running" /> : null}
                  {status.worker ? (
                    status.worker.reachable && status.worker.replay ? (
                      <Fact label="Drawing service" ok yes={REPLAY_WORKER_LINE} no="" />
                    ) : (
                      <Fact label="Drawing service key" ok={status.worker.reachable && status.worker.key_set} yes="Set" no={status.worker.reachable ? "Not set" : "Drawing service not reachable"} />
                    )
                  ) : null}
                </dl>
              ) : null}
              <p className={styles.hint}>{SETTINGS_SET_NOTE}</p>
              <DisabledAction label="Check again" icon={<RetryIcon size={20} />} />
            </Sub>

            {status && !status.models ? null : (
            <Sub title="Models for each step">
              {status?.models ? (
                <div className={styles.tableWrap}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th scope="col">Step</th>
                        <th scope="col">Model</th>
                        <th scope="col">Thinking (sent)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {status.models.map((m) => (
                        <tr key={m.step}>
                          <th scope="row">{STEP_NAMES[m.step] ?? m.step}</th>
                          <td>{m.model}</td>
                          <td>
                            {thinkingSent(m.model, m.thinking)}
                            {thinkingSent(m.model, m.thinking) !== m.thinking ? <span className={styles.asked}>Asked: {m.thinking}</span> : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className={styles.hint}>The models are shown when the server can be reached.</p>
              )}
              <p className={styles.hint}>{SETTINGS_MODELS_NOTE}</p>
              <DisabledAction label="Change models" />
            </Sub>
            )}
          </>
        ) : null}
      </>
    ),
    about: (
      <>
        <div className={styles.sub}>
          <p className={styles.strong} data-settings="version">
            {settingsVersion(APP_VERSION)}
          </p>
          <a className={styles.ext} href={GITHUB_URL} rel="noopener noreferrer">
            {GITHUB_URL.replace(/^https:\/\//, "")}
            <ExternalIcon size={18} />
          </a>
          <Link className={styles.ext} href="/privacy" prefetch={fetchAhead("/privacy")}>
            {PRIVACY_LINK}
          </Link>
          <WatchIntro />
        </div>
        <Sub title={aboutHeading(serverFacts)}>
          <p className={styles.note}>{SETTINGS_LEAVES}</p>
        </Sub>
        <Sub title="Limits">{status ? <p>{limitsSettingsLine({ ...status.limits })}</p> : <p>A book can be up to 60 MB, 75 PDF pages and 17,500 words.</p>}</Sub>
        <Sub title="Where the data is">
          <p>{SETTINGS_DATA}</p>
        </Sub>
        {serverFacts ? (
          <Sub title="Cost">
            <p>{SETTINGS_COST}</p>
          </Sub>
        ) : null}
        <Sub title="Credits and licences">
          <p>{SETTINGS_CREDITS}</p>
        </Sub>
      </>
    ),
  };

  // With accounts on, the chapters depend on who this is: wait for the answer, then draw the right ones at once (no chapter arrives late and
  // pushes the rest down). Offline is an answer: the guest's chapters, with the band. With accounts off nobody is asked.
  const waiting = features.accounts && me.status === "loading";
  // An address with a chapter in it (/settings#model) opens there: the browser looked for the chapter before it was drawn. Not for a person who
  // has scrolled already, or whose place the browser kept.
  useEffect(() => {
    if (waiting || window.scrollY > 0) return;
    const id = window.location.hash.slice(1);
    if ((BUILT as readonly string[]).includes(id)) document.getElementById(id)?.scrollIntoView();
  }, [waiting, keyLeft]);
  if (waiting) return <SettingsSkeleton />;

  return (
    <main id="main" className={styles.main}>
      {status === null ? (
        <div className={styles.offline}>
          <OfflineGate
            onRetry={() => {
              void refresh();
              if (me.status === "offline") void me.refresh();
            }}
          />
        </div>
      ) : null}
      <div className={styles.top}>
        <h1 className={styles.h1}>Settings</h1>
        <nav aria-label="Contents" className={styles.toc}>
          <p className={styles.kick} aria-hidden="true">
            Contents
          </p>
          <ol className={styles.tocList} onFocus={keepRingInView}>
            {chapters.map((c) => (
              <li key={c.id}>
                <a href={`#${c.id}`} className={styles.tocLink}>
                  <span className={styles.tocNum}>{c.number}</span>
                  {c.title}
                  {/* its place is there before the number is known */}
                  {c.id === "reports" ? (
                    <span className={cx(styles.tocCount, !openReports && styles.tocCountOff)} data-open-reports={openReports}>
                      <span aria-hidden="true">{openReports}</span>
                      <span className="sr-only">{REPORTS.open(openReports)}</span>
                    </span>
                  ) : null}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </div>
      <div className={styles.chapters}>
        {/* with accounts off nobody can sign in: the lede stays as it was */}
        <p className={styles.lede}>{settingsLede(me.user !== null || !features.accounts)}</p>
        {chapters.map((c) => (
          <section key={c.id} id={c.id} className={styles.chapter} aria-labelledby={`${c.id}-title`}>
            <div className={styles.label}>
              <ChapterLabel number={c.number} id={`${c.id}-title`} size={22}>
                {c.title}
              </ChapterLabel>
              {c.id === "reports" && openReports ? <Badge>{REPORTS.open(openReports)}</Badge> : null}
            </div>
            <div className={styles.body}>{panels[c.id]}</div>
          </section>
        ))}
      </div>
    </main>
  );
}

/** A control that is off, with the reason written beside it (never only in a tooltip). */
function DisabledAction({ label, icon }: { label: string; icon?: ReactNode }) {
  return (
    <div className={styles.off}>
      <Button variant="secondary" size="sm" disabled why={NOT_AVAILABLE} iconStart={icon}>
        {label}
      </Button>
    </div>
  );
}
