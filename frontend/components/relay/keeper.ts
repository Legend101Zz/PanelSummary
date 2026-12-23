import type { OwnKeyRun } from "@/lib/api";
import type { connectRelay } from "@/lib/ownKey/relayTab";

/** What the page shows of its line to our server. "lost": it was open or tried to be, and tries again by itself. */
export interface RelayLine {
  state: "off" | "connecting" | "open" | "lost";
  /** The requests that went from this tab to the provider for the run. */
  calls: number;
  run: OwnKeyRun | null;
}
export const OFF: RelayLine = { state: "off", calls: 0, run: null };

/** What the keeper hears of a connection. */
export type Hears = Required<Pick<Parameters<typeof connectRelay>[0], "onState" | "onCall" | "onRun">>;

/** A press waits so long for the socket. */
export const READY_WITHIN_MS = 15_000;
/** So long the line stays for a run that the server has not named yet. It looks for one every 5 seconds. */
export const HELD_MS = 60_000;
/** An answer of ours that was on its way can name a run that has ended. */
const OVER_FOR_MS = 10_000;
/** After so many failed tries the page asks whether there still is a run: own keys can be switched off, and the browser hears nothing of that. */
const ASK_AFTER = 3;

export type Keeper = ReturnType<typeof relayKeeper>;

/**
 * Decides when this tab has a line to our server, and for which run. The line is there while a run on the person's key is at work, and for a moment
 * before one starts. What goes over it is lib/ownKey/relayTab.ts alone.
 */
export function relayKeeper({ connect, report, askAgain }: { connect: (on: Hears) => { close(): void }; report: (line: RelayLine) => void; askAgain: () => void }) {
  let line = OFF;
  let socket: { close(): void } | null = null;
  /** The server has named the run that the line is for. */
  let told = false;
  let held: ReturnType<typeof setTimeout> | null = null;
  let failed = 0;
  /** The socket was ended together with an older run while a new one was starting. That is worth one more try. */
  let cameBack = false;
  /** The calls of this run on earlier connections. */
  let before = 0;
  let onThis = 0;
  let over = { edition: "", at: 0 };
  let waiting: ((open: boolean) => void)[] = [];

  const set = (change: Partial<RelayLine>) => {
    line = { ...line, ...change };
    report(line);
  };
  const answer = (open: boolean) => {
    const all = waiting;
    waiting = [];
    all.forEach((tell) => tell(open));
  };
  const letGo = () => {
    if (held) clearTimeout(held);
    held = null;
  };
  const hold = () => {
    letGo();
    cameBack = false;
    held = setTimeout(() => {
      held = null;
      if (!told) end("clock");
    }, HELD_MS);
  };
  const isFor = (run: OwnKeyRun) => {
    if (line.run?.edition_id !== run.edition_id) before = -onThis;
    set({ run, calls: before + onThis });
  };

  function close() {
    letGo();
    socket?.close();
    socket = null;
    told = false;
    before = onThis = failed = 0;
    if (line.state !== "off") {
      line = OFF;
      report(line);
    }
    answer(false);
  }
  /** The run is over, or the server does not want this tab. What the page knows of the person's run may be old now. */
  function end(saysWho: "server" | "clock" = "server") {
    if (line.run && saysWho === "server") over = { edition: line.run.edition_id, at: Date.now() };
    close();
    askAgain();
  }

  function dial() {
    socket?.close();
    before += onThis;
    onThis = 0;
    if (line.state !== "lost") set({ state: "connecting" });
    socket = connect({
      onState(state) {
        if (state === "open") {
          failed = 0;
          set({ state });
          answer(true);
        } else if (state === "closed") {
          set({ state: "lost" });
          if (++failed % ASK_AFTER === 0) askAgain();
        } else if (state === "refused") {
          if (!held || cameBack) return end();
          cameBack = true;
          dial();
        }
      },
      onCall({ calls }) {
        onThis = calls;
        set({ calls: before + onThis });
      },
      onRun(run) {
        if (run) {
          letGo();
          told = true;
          isFor(run);
        } else if (held) told = false;
        else end();
      },
    });
  }

  return {
    line: () => line,
    /** A run is at work, as the server's answer about this person says. */
    open(run: OwnKeyRun) {
      if (socket || (over.edition === run.edition_id && Date.now() - over.at < OVER_FOR_MS)) return;
      line = { ...line, run };
      dial();
    },
    /** The same answer names no run. An open socket knows better. */
    noRun() {
      if (socket && !held && line.state !== "open") close();
    },
    /** For a paid press: true once the socket is open. It then stays for a moment, so that the run finds it. */
    ready(): Promise<boolean> {
      hold();
      if (!socket || line.state === "lost") dial();
      if (line.state === "open") return Promise.resolve(true);
      return new Promise((resolve) => {
        const late = setTimeout(() => {
          waiting = waiting.filter((tell) => tell !== settle);
          if (!told) close();
          resolve(false);
        }, READY_WITHIN_MS);
        const settle = (open: boolean) => {
          clearTimeout(late);
          resolve(open);
        };
        waiting.push(settle);
      });
    },
    /** The server has started this run on the person's key. */
    start(run: OwnKeyRun) {
      if (told && line.run?.edition_id === run.edition_id) return;
      told = false;
      hold();
      isFor(run);
      if (!socket) dial();
    },
    /** The computer slept: the socket may look open and be dead. */
    wake() {
      if (socket) dial();
    },
    /** At once: no call goes on, and the key is not read again. */
    close,
  };
}
