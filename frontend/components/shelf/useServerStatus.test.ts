import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerStatus } from "@/lib/api";
import { useServerStatus } from "./useServerStatus";

// The hook without React or a page: its state is what the test says it is, its effects run when the test runs them, and usePoll
// (whose scheduler has its own tests in lib/hooks.test.ts: one run at a time, nothing while the tab is hidden) only records what
// it is asked to do.
const held = vi.hoisted(() => ({ value: undefined as unknown, effects: [] as (() => void | (() => void))[], poll: vi.fn(), getStatus: vi.fn() }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [held.value, (next: unknown) => void (held.value = next)],
  useRef: (current: unknown) => ({ current }),
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void) => void held.effects.push(effect),
}));
vi.mock("@/lib/hooks", () => ({ usePoll: held.poll }));
vi.mock("@/lib/api", () => ({ getStatus: held.getStatus }));

const use = (value: ServerStatus | null | undefined) => {
  held.value = value;
  held.effects = [];
  held.poll.mockClear();
  const hook = useServerStatus();
  const [run, ms, active] = held.poll.mock.calls[0] as [() => Promise<void>, number, boolean];
  return { ...hook, run, ms, active };
};
/** Requests that answer when the test says. */
const heldRequests = () => {
  const answer: ((s: ServerStatus | null) => void)[] = [];
  held.getStatus.mockImplementation(() => new Promise((resolve) => answer.push(resolve)));
  return answer;
};
const settle = () => new Promise((r) => setTimeout(r, 0));
const up = { api: "ok" } as ServerStatus;

describe("useServerStatus asks again while its answer is missing", () => {
  beforeEach(() => void held.getStatus.mockReset());

  it("every 15 seconds once the server could not be reached", () => {
    const { ms, active } = use(null);
    expect([ms, active]).toEqual([15_000, true]);
  });

  it("not once it has an answer, and not beside the first request", () => {
    expect(use(up).active).toBe(false);
    expect(use(undefined).active).toBe(false);
  });

  it("what it runs asks the server and keeps the answer", async () => {
    const { run } = use(null);
    held.getStatus.mockResolvedValue(up);
    await run();
    expect(held.value).toEqual(up);
  });
});

describe("useServerStatus: only the newest request reports", () => {
  beforeEach(() => void held.getStatus.mockReset());

  it("drops an older answer that arrives last", async () => {
    const answer = heldRequests();
    const { refresh } = use(undefined);
    void refresh();
    void refresh();
    answer[1](up);
    await settle();
    answer[0](null);
    await settle();
    expect(held.value).toEqual(up);
  });

  it("drops the first request's answer too, when a later one was made meanwhile", async () => {
    const answer = heldRequests();
    const { refresh } = use(undefined);
    held.effects.forEach((e) => e());
    void refresh();
    answer[1](up);
    await settle();
    answer[0](null);
    await settle();
    expect(held.value).toEqual(up);
  });

  it("reports nothing once the page has gone", async () => {
    const answer = heldRequests();
    use(undefined);
    const gone = held.effects.map((e) => e());
    gone.forEach((undo) => undo?.());
    answer[0](up);
    await settle();
    expect(held.value).toBeUndefined();
  });
});
