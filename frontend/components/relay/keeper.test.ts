import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnKeyRun } from "@/lib/api";
import type { RelayState } from "@/lib/ownKey/relayTab";
import { HELD_MS, READY_WITHIN_MS, relayKeeper } from "./keeper";
import type { RelayLine } from "./relay";

const RUN: OwnKeyRun = { edition_id: "a".repeat(24), book_id: "b".repeat(24) };
const NEXT: OwnKeyRun = { edition_id: "c".repeat(24), book_id: "d".repeat(24) };

/** A keeper with made-up connections: `at(0)` is the first one that it made. */
function kept() {
  const made: { onState(s: RelayState): void; onCall(n: { calls: number }): void; onRun(run: OwnKeyRun | null): void; closed: boolean }[] = [];
  const said: RelayLine[] = [];
  const ask = vi.fn();
  const keeper = relayKeeper({
    connect: (on) => {
      const mine = { ...on, closed: false };
      made.push(mine);
      on.onState("connecting");
      return { close: () => void (mine.closed = true) };
    },
    report: (line) => void said.push(line),
    askAgain: ask,
  });
  return { keeper, made, ask, now: () => keeper.line(), said };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the line for a run that is at work", () => {
  it("opens one connection, says what it does, and counts the calls", () => {
    const { keeper, made, now, said } = kept();
    expect(now()).toEqual({ state: "off", calls: 0, run: null });
    keeper.open(RUN);
    expect(now().state).toBe("connecting");
    keeper.open(RUN);
    expect(made).toHaveLength(1);
    made[0].onState("open");
    made[0].onRun(RUN);
    made[0].onCall({ calls: 1 });
    made[0].onCall({ calls: 2 });
    expect(now()).toEqual({ state: "open", calls: 2, run: RUN });
    expect(said.at(-1)).toEqual(now());
  });

  it("ends with the run, and the page asks who is here again", () => {
    const { keeper, made, now, ask } = kept();
    keeper.open(RUN);
    made[0].onState("open");
    made[0].onRun(RUN);
    made[0].onRun(null);
    expect(made[0].closed).toBe(true);
    expect(now()).toEqual({ state: "off", calls: 0, run: null });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("does not open again for a run that the server has just called over: an answer that was on its way still named it", () => {
    const { keeper, made } = kept();
    keeper.open(RUN);
    made[0].onState("open");
    made[0].onRun(null);
    keeper.open(RUN);
    expect(made).toHaveLength(1);
    keeper.open(NEXT);
    expect(made).toHaveLength(2);
    made[1].onRun(null);
    vi.advanceTimersByTime(20_000);
    keeper.open(NEXT);
    expect(made).toHaveLength(3);
  });

  it("is lost until it is open again, and goes on counting", () => {
    const { keeper, made, now } = kept();
    keeper.open(RUN);
    made[0].onState("open");
    made[0].onRun(RUN);
    made[0].onCall({ calls: 3 });
    made[0].onState("closed");
    expect(now()).toMatchObject({ state: "lost", calls: 3, run: RUN });
    made[0].onState("connecting");
    expect(now().state).toBe("lost");
    made[0].onState("open");
    made[0].onCall({ calls: 4 });
    expect(now()).toMatchObject({ state: "open", calls: 4 });
  });

  it("asks who is here again after some failed tries, and ends when there is no run any more", () => {
    const { keeper, made, now, ask } = kept();
    keeper.open(RUN);
    made[0].onState("closed");
    made[0].onState("closed");
    expect(ask).not.toHaveBeenCalled();
    made[0].onState("closed");
    expect(ask).toHaveBeenCalledTimes(1);
    keeper.noRun();
    expect([now().state, made[0].closed]).toEqual(["off", true]);
  });

  it("does not take an old answer for the end while it is open: the server says when the run ends", () => {
    const { keeper, made, now } = kept();
    keeper.open(RUN);
    made[0].onState("open");
    keeper.noRun();
    expect(now().state).toBe("open");
  });

  it("stops for good when the server does not want this tab", () => {
    const { keeper, made, now, ask } = kept();
    keeper.open(RUN);
    made[0].onState("refused");
    expect([now().state, made[0].closed, made.length]).toEqual(["off", true, 1]);
    expect(ask).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60 * 60_000);
    expect(made).toHaveLength(1);
  });

  it("makes a new connection after the computer slept, for the same run and with the same count", () => {
    const { keeper, made, now } = kept();
    keeper.wake();
    expect(made).toHaveLength(0);
    keeper.open(RUN);
    made[0].onState("open");
    made[0].onRun(RUN);
    made[0].onCall({ calls: 5 });
    keeper.wake();
    expect([made.length, made[0].closed]).toEqual([2, true]);
    made[1].onState("open");
    made[1].onRun(RUN);
    made[1].onCall({ calls: 1 });
    expect(now()).toEqual({ state: "open", calls: 6, run: RUN });
  });
});

describe("a paid press", () => {
  it("is ready when the socket is open, and not before", async () => {
    const { keeper, made } = kept();
    let ready: boolean | undefined;
    const waits = keeper.ready().then((r) => (ready = r));
    await vi.advanceTimersByTimeAsync(1000);
    expect(ready).toBeUndefined();
    made[0].onState("open");
    await waits;
    expect(ready).toBe(true);
    await expect(keeper.ready()).resolves.toBe(true); // the same line
    expect(made).toHaveLength(1);
  });

  it("makes a new connection at once when the line is lost", async () => {
    const { keeper, made } = kept();
    keeper.open(RUN);
    made[0].onState("closed");
    const waits = keeper.ready();
    expect([made.length, made[0].closed]).toEqual([2, true]);
    made[1].onState("open");
    await expect(waits).resolves.toBe(true);
  });

  it("gives up after a while, and leaves nothing open", async () => {
    const { keeper, made, now } = kept();
    const waits = keeper.ready();
    await vi.advanceTimersByTimeAsync(READY_WITHIN_MS);
    await expect(waits).resolves.toBe(false);
    expect([made[0].closed, now().state]).toEqual([true, "off"]);
  });

  it("gives up without ending the line of a run at work", async () => {
    const { keeper, made, now } = kept();
    keeper.open(RUN);
    made[0].onState("open");
    made[0].onRun(RUN);
    made[0].onState("closed");
    const waits = keeper.ready();
    await vi.advanceTimersByTimeAsync(READY_WITHIN_MS);
    await expect(waits).resolves.toBe(false);
    expect(now()).toMatchObject({ state: "lost", run: RUN });
  });

  it("holds the line while the server has not seen the new run yet", async () => {
    const { keeper, made, now } = kept();
    const waits = keeper.ready();
    made[0].onState("open");
    made[0].onRun(null);
    await waits;
    keeper.start(RUN);
    made[0].onRun(null);
    expect(now()).toEqual({ state: "open", calls: 0, run: RUN });
    made[0].onRun(RUN);
    vi.advanceTimersByTime(HELD_MS);
    expect(now().state).toBe("open");
    made[0].onRun(null);
    expect(now().state).toBe("off");
  });

  it("does not hold it for ever", async () => {
    const { keeper, made, now } = kept();
    const waits = keeper.ready(); // and then the server refuses the start
    made[0].onState("open");
    await waits;
    vi.advanceTimersByTime(HELD_MS);
    expect(now().state).toBe("off");
  });

  it("may open again at once when only the time was up: the answer about this person decides", async () => {
    const { keeper, made } = kept();
    keeper.start(RUN);
    made[0].onState("closed");
    vi.advanceTimersByTime(HELD_MS);
    keeper.open(RUN);
    expect(made).toHaveLength(2);
  });

  it("keeps the line of the run that is at work when another start was refused", async () => {
    const { keeper, made, now } = kept();
    keeper.open(RUN);
    made[0].onState("open");
    made[0].onRun(RUN);
    await keeper.ready();
    vi.advanceTimersByTime(HELD_MS);
    expect(now()).toMatchObject({ state: "open", run: RUN });
  });

  it("comes back once when the server ends the socket with the run before", async () => {
    const { keeper, made, now } = kept();
    keeper.open(RUN);
    made[0].onState("open");
    made[0].onRun(RUN);
    await keeper.ready();
    keeper.start(NEXT);
    made[0].onRun(null); // the end of the first one, and with it the socket
    made[0].onState("refused");
    expect([made.length, now().run]).toEqual([2, NEXT]);
    made[1].onState("refused");
    expect([made.length, now().state]).toEqual([2, "off"]);
  });

  it("counts from 0 for another run", () => {
    const { keeper, made, now } = kept();
    keeper.open(RUN);
    made[0].onState("open");
    made[0].onRun(RUN);
    made[0].onCall({ calls: 7 });
    made[0].onRun(NEXT);
    expect(now().calls).toBe(0);
    made[0].onCall({ calls: 8 });
    expect(now().calls).toBe(1);
  });
});

describe("the page closes it", () => {
  it("at once, also while a press waits", async () => {
    const { keeper, made, now } = kept();
    const waits = keeper.ready();
    keeper.close();
    expect([made[0].closed, now().state]).toEqual([true, "off"]);
    await expect(waits).resolves.toBe(false);
  });
});
