import type { ReactNode } from "react";
import type { EditionDetail, OwnKeyStop } from "@/lib/api";
import { OWN_KEY, PAID_AGAIN, WITH_OURS } from "@/lib/words";
import { BoltIcon, BrowserIcon, Button, ClockIcon, CoinsIcon, KeyIcon, PaidButton, PauseIcon, ProblemIcon, RetryIcon, formatCount, formatUsd } from "@/components/ui";
import { FreeReason, type FreeView } from "./FreePages";
import type { OwnWay, Ways } from "./goOn";
import { RunNote } from "./RunNote";
import page from "./Book.module.css";
import styles from "./OwnKeyRun.module.css";

/** Where a key of one's own is added, looked at and tested. */
export const KEY_SETTINGS = "/settings#model";

/** What the parts of the page know of a run on the person's own key. */
export interface OwnRunView {
  /** Which browser makes the calls: this one, or another one, because this one has no key. Null: not known, or it is stopping. */
  at: "here" | "elsewhere" | null;
  calls: number;
}

// ---- while it is drawn -------------------------------------------------------------------------------------------------------------

/** "Keep this tab open.", or that another browser draws it. */
export function DrawsFrom({ at }: { at: OwnRunView["at"] }) {
  if (!at) return null;
  if (at === "elsewhere")
    return (
      <RunNote icon={<BrowserIcon />} title={OWN_KEY.elsewhere.title} inline>
        {OWN_KEY.elsewhere.line}
      </RunNote>
    );
  return (
    <div role="note" className={styles.here} data-draws="here">
      <BrowserIcon size={26} />
      <p>
        <b>{OWN_KEY.here.title}</b> {OWN_KEY.here.line}
      </p>
    </div>
  );
}

/** "Calls to MiniMax: 41 · your cost so far about $0.38". It is not live: a screen reader would read out every call. */
export function OwnCalls({ calls, cost }: { calls: number; cost: number }) {
  return (
    <p className={styles.calls} data-own-calls={calls}>
      <span>
        <BoltIcon />
        {OWN_KEY.calls} <b>{formatCount(calls)}</b>
      </span>
      {cost > 0 ? (
        <>
          <span aria-hidden="true">·</span>
          <span>
            {OWN_KEY.cost} <b>{formatUsd(cost)}</b>
          </span>
        </>
      ) : null}
    </p>
  );
}

// ---- when it has stopped ---------------------------------------------------------------------------------------------------------

type Stopped = Pick<EditionDetail, "status" | "provider_stop" | "pages" | "page_total">;

/** The words of a stop on the own key; null: it stopped for another reason. */
export function ownStop(e: Stopped) {
  const code = e.status === "failed" ? e.provider_stop?.code : null;
  if (!code?.startsWith("OWN_KEY_")) return null;
  const drawn = e.pages.filter((p) => p.status === "accepted").length;
  return { code: code as OwnKeyStop, ...OWN_KEY.stopped(code as OwnKeyStop, drawn, e.page_total || e.pages.length) };
}

const STOP_ICON: Partial<Record<OwnKeyStop, ReactNode>> = { OWN_KEY_WRONG: <KeyIcon />, OWN_KEY_NO_CREDIT: <CoinsIcon />, OWN_KEY_LIMIT: <ClockIcon />, OWN_KEY_UNAVAILABLE: <ProblemIcon />, OWN_KEY_BAD_ANSWER: <ProblemIcon /> };

export function OwnStopNote({ stop }: { stop: NonNullable<ReturnType<typeof ownStop>> }) {
  return (
    <RunNote icon={STOP_ICON[stop.code] ?? <PauseIcon />} title={stop.title} inline>
      {stop.next || null}
    </RunNote>
  );
}

/** Under "Keep drawing" after a pause: how the next one is avoided. */
export function WhyItPaused() {
  return (
    <p className={styles.why}>
      <BrowserIcon />
      <span>{OWN_KEY.why}</span>
    </p>
  );
}

// ---- the ways on ------------------------------------------------------------------------------------------------------------------------

export function NoKeyLine() {
  return <p className={styles.noKey}>{OWN_KEY.noKey}</p>;
}
export function AddKeyButton({ main = true, check = false }: { main?: boolean; check?: boolean }) {
  return (
    <Button variant={main ? "primary" : "secondary"} size="lg" href={KEY_SETTINGS} iconStart={<KeyIcon size={22} />}>
      {check ? OWN_KEY.checkKey : OWN_KEY.addKey}
    </Button>
  );
}

/** What a press of the two ways is called: to go on with a manga that stopped, to try one again that failed at the start, and to draw the missing pages. */
export type GoOnKind = "resume" | "tryAgain" | "retry";

export interface GoOnProps {
  ways: Ways;
  kind: GoOnKind;
  /** The newest run was on the own key, or no other way is open: Keep drawing, which is said of no other key, need not say whose it is. */
  plain: boolean;
  /** The person's lane on PanelSummary's key. */
  oursIs: "free" | "owner";
  /** Ours can't go on now; the page says why. */
  oursBlocked: boolean;
  view: FreeView;
  /** The way whose press is out. */
  busy: "own" | "ours" | null;
  held?: boolean;
  onGo: (on: "own" | "ours") => void;
  /** The other buttons of the state, before these and after them. */
  before?: ReactNode;
  children?: ReactNode;
}

// no words stand on both lists: the button of a retry says whose money it spends, also where the other way is not open
const OURS = { resume: "Resume drawing", tryAgain: "Try again", retry: "Retry failed pages" } as const;
const OWN = { resume: OWN_KEY.keep, tryAgain: OWN_KEY.tryAgainOwn, retry: OWN_KEY.retryOwn } as const;
const AGAIN = { resume: PAID_AGAIN.resume, tryAgain: PAID_AGAIN.tryAgain, retry: PAID_AGAIN.retry } as const;

/** The buttons that go on with a manga that rests, the main one first and alone in orange (retry: none, the read button is the main one). */
export function GoOnButtons({ ways, kind, plain, oursIs, oursBlocked, view, busy, held, onGo, before = null, children = null }: GoOnProps) {
  const main = (on: "own" | "ours") => ways.first === on && kind !== "retry";
  const press = (on: "own" | "ours", label: string, again: string) => (
    <PaidButton key={on} again={again} variant={main(on) ? "primary" : "secondary"} size="lg" iconStart={<RetryIcon size={22} />} onClick={() => onGo(on)} loading={busy === on} disabled={held} accessibleName={busy === on && kind === "retry" ? `${label}: retrying` : undefined}>
      {busy === on ? (kind === "retry" ? "Retrying" : "Resuming") : label}
    </PaidButton>
  );
  const ours = !ways.ours || oursBlocked ? null : press("ours", ways.first === "ours" ? OURS[kind] : WITH_OURS[oursIs][kind === "retry" ? "retry" : "keep"], AGAIN[kind]);
  const ownLabel = kind === "resume" && !plain ? OWN_KEY.keepOwn : OWN[kind];
  const own = ways.own ? <OwnControl key="own" way={ways.own} main={main("own")} button={press("own", ownLabel, kind === "resume" ? PAID_AGAIN.keep : AGAIN[kind])} /> : null;
  const wait = ways.own?.does === "wait" ? <FreeReason block={ways.own.why} view={{ ...view, said: !!ways.own.said }} /> : null;
  if (!ours && (!own || wait) && !before && !children) return wait;
  return (
    <>
      {ways.own?.does === "add" ? <NoKeyLine /> : null}
      {wait}
      <div className={page.actions}>
        {before}
        {ways.first === "own" ? [own, ours] : [ours, own]}
        {children}
      </div>
    </>
  );
}

function OwnControl({ way, main, button }: { way: OwnWay; main: boolean; button: ReactNode }) {
  switch (way.does) {
    case "draw":
      return button;
    case "add":
      return <AddKeyButton main={main} />;
    case "check":
      return <AddKeyButton main={main} check />;
    case "look":
      return <span className={page.ctaHold} aria-hidden="true" data-reserve="own-key" />;
    case "wait":
      return null; // its reason stands over the buttons
  }
}
