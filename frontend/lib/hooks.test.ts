import { describe, expect, it } from "vitest";
import { COME_BACK_MS, createComeBack, createPoll } from "./hooks";

/** A clock the test turns by hand: one timer list, and whether the tab is shown. */
function handClock() {
  const timers = new Map<number, () => void>();
  let id = 0;
  const clock = {
    shown: true,
    setTimeout: (fn: () => void) => {
      timers.set(++id, fn);
      return id;
    },
    clearTimeout: (handle: unknown) => void timers.delete(handle as number),
    visible: () => clock.shown,
  };
  return {
    clock,
    waiting: () => timers.size,
    /** The time of every waiting timer has come. */
    fire: () => {
      const due = [...timers.values()];
      timers.clear();
      for (const fn of due) fn();
    },
  };
}

/** A task that stays out until the test lets it end. */
function slowTask() {
  const state = { calls: 0, out: 0, most: 0, end: (_fail?: boolean) => {} };
  const task = () =>
    new Promise<void>((resolve, reject) => {
      state.calls++;
      state.most = Math.max(state.most, ++state.out);
      state.end = (fail) => {
        state.out--;
        if (fail) reject(new Error("down"));
        else resolve();
      };
    });
  return { state, task };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("createPoll: one run at a time", () => {
  const made = () => {
    const h = handClock();
    const t = slowTask();
    const poll = createPoll(t.task, 1000, h.clock);
    poll.start();
    return { ...h, ...t, poll };
  };

  it("runs when its time has come, and sets the next time only after the run has ended", async () => {
    const { state, fire, waiting } = made();
    expect(state.calls).toBe(0);
    fire();
    expect(state.calls).toBe(1);
    expect(waiting()).toBe(0);
    state.end();
    await settle();
    expect(waiting()).toBe(1);
  });

  it('"visible" while a run waits for its answer starts no second chain', async () => {
    const { state, fire, waiting, poll } = made();
    fire();
    poll.onVisible();
    expect(state.calls).toBe(1);
    state.end();
    await settle();
    expect(waiting()).toBe(1);
  });

  it("over 10 turns, with the tab shown again during each, the task never overlaps itself", async () => {
    const { state, fire, waiting, poll } = made();
    for (let i = 0; i < 10; i++) {
      fire();
      poll.onVisible();
      poll.onVisible();
      state.end(i % 2 === 1); // a failed run goes on like a good one
      await settle();
      expect(waiting()).toBe(1);
    }
    expect(state.calls).toBe(10);
    expect(state.most).toBe(1);
  });

  it('"visible" while the timer waits runs at once, and leaves one chain', async () => {
    const { state, waiting, poll } = made();
    poll.onVisible();
    expect(state.calls).toBe(1);
    expect(waiting()).toBe(0);
    state.end();
    await settle();
    expect(waiting()).toBe(1);
  });

  it("a hidden tab asks nothing, and the chain goes on", async () => {
    const { state, fire, waiting, poll, clock } = made();
    clock.shown = false;
    fire();
    await settle();
    poll.onVisible();
    expect(state.calls).toBe(0);
    expect(waiting()).toBe(1);
  });

  it("after stop nothing runs, also when a run ends later", async () => {
    const { state, fire, waiting, poll } = made();
    fire();
    poll.stop();
    state.end();
    await settle();
    expect(waiting()).toBe(0);
    poll.onVisible();
    fire();
    expect(state.calls).toBe(1);
  });
});

describe("createComeBack: the person comes back to the tab", () => {
  const made = () => {
    const at = { now: 1000, shown: true };
    const seen = { calls: 0 };
    return { at, seen, back: createComeBack(() => void seen.calls++, { now: () => at.now, visible: () => at.shown }) };
  };
  it("asks once for one return: the tab is shown, and the window gets the focus", () => {
    const { seen, back } = made();
    expect(seen.calls).toBe(0);
    back();
    back();
    expect(seen.calls).toBe(1);
  });
  it("not more than once every few seconds, however often the tab changes", () => {
    const { at, seen, back } = made();
    for (let t = 0; t < COME_BACK_MS; t += 100) {
      at.now = 1000 + t;
      back();
    }
    expect(seen.calls).toBe(1);
    at.now = 1000 + COME_BACK_MS;
    back();
    expect(seen.calls).toBe(2);
    expect(COME_BACK_MS).toBeGreaterThanOrEqual(2000);
    expect(COME_BACK_MS).toBeLessThanOrEqual(10_000);
  });
  it("a tab that is being hidden asks nothing, and does not use up the return", () => {
    const { at, seen, back } = made();
    at.shown = false;
    back();
    expect(seen.calls).toBe(0);
    at.shown = true;
    back();
    expect(seen.calls).toBe(1);
  });
  it("a question that fails is over: the next return asks again", () => {
    const at = { now: 0 };
    let calls = 0;
    const back = createComeBack(() => (calls++, Promise.reject(new Error("down"))), { now: () => at.now, visible: () => true });
    back();
    at.now = COME_BACK_MS;
    back();
    expect(calls).toBe(2);
  });
});
