import type { HeroState } from "./Volume";

/**
 * What the phone's bottom bar holds (design B, carried note 3):
 * - "generate": while choosing what to draw, the live total and the ONE Generate button (paid);
 * - "review": while the plan waits for its review, one line and "Draw the pages" (paid);
 * - "before-page-1": a run is going (or waits in line) and page 1 is not drawn: one line and a turned-off button, nothing a tap can start;
 * - "run": a run is going and page 1 can be read: the read button and Stop;
 * - "read": the run has ended and there is something to read: one line and the read button only;
 * - "none": no bar.
 */
export type PhoneBarKind = "none" | "generate" | "review" | "before-page-1" | "run" | "read";

export interface PhoneBarInput {
  /** The phone layout (the page's `(max-width: 820px)`). */
  narrow: boolean;
  /** The state the page shows. */
  state: HeroState;
  /** The book has an edition (a run, or a plan that waits). */
  hasEdition: boolean;
  /** The edition waits for the plan review (awaiting_plan_review). */
  awaiting: boolean;
  /** The run is going (queued, understanding, planning, drawing). */
  active: boolean;
  /** There is something to read: page 1 is drawn, or the run ended with drawn pages. */
  canRead: boolean;
}

export interface PhoneBar {
  show: boolean;
  kind: PhoneBarKind;
  /** Where the page's one Generate manga button is: in the bar, in the page body, or nowhere (the state has none). */
  generate: "bar" | "body" | "none";
}

/** The states the run panel shows (the page's RunState). */
const RUN_STATES: ReadonlySet<HeroState> = new Set<HeroState>(["queued", "drawing", "ready1", "stopped", "partial", "finished", "run-failed"]);
/** The states with a Generate manga button: before a run, the chooser, and a PDF still being read (where it is off). */
const GENERATE_STATES: ReadonlySet<HeroState> = new Set<HeroState>(["before", "choose", "reading"]);

/**
 * The phone bar of the book page. On a phone the bottom bar holds the buttons and one line of status while choosing,
 * while the plan waits, while the run is going and, once there is something to read, after the run too (the read button
 * only): the bar never goes away under a finger that meant Read or Stop, so a paid button in the body cannot take their
 * place. A desktop has no bar. The one Generate button is in the bar while choosing on a phone, in the body otherwise.
 */
export function phoneBar(i: PhoneBarInput): PhoneBar {
  const generate = !GENERATE_STATES.has(i.state) ? "none" : i.narrow && i.state === "choose" ? "bar" : "body";
  const none: PhoneBar = { show: false, kind: "none", generate };
  if (!i.narrow) return none;
  if (i.state === "choose") return { show: true, kind: "generate", generate };
  if (i.hasEdition && i.awaiting) return { show: true, kind: "review", generate };
  if (i.hasEdition && RUN_STATES.has(i.state) && (i.active || i.canRead)) {
    return { show: true, kind: !i.active ? "read" : i.canRead ? "run" : "before-page-1", generate };
  }
  return none;
}
