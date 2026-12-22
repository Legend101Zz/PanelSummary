import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerStatus } from "@/lib/api";
import { useServerStatus } from "./useServerStatus";

// The hook without React or a page: its state is what the test says it is, and usePoll (whose scheduler has its own tests in
// lib/hooks.test.ts: one run at a time, nothing while the tab is hidden) only records what it is asked to do.
const held = vi.hoisted(() => ({ value: undefined as unknown, poll: vi.fn(), getStatus: vi.fn() }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: () => [held.value, (next: unknown) => void (held.value = next)],
  useCallback: (fn: unknown) => fn,
  useEffect: () => undefined,
}));
vi.mock("@/lib/hooks", () => ({ usePoll: held.poll }));
vi.mock("@/lib/api", () => ({ getStatus: held.getStatus }));

const ask = (value: ServerStatus | null | undefined) => {
  held.value = value;
  held.poll.mockClear();
  useServerStatus();
  return held.poll.mock.calls[0] as [() => Promise<void>, number, boolean];
};

describe("useServerStatus asks again while its answer is missing", () => {
  beforeEach(() => held.getStatus.mockReset());

  it("every 15 seconds once the server could not be reached", () => {
    const [, ms, active] = ask(null);
    expect([ms, active]).toEqual([15_000, true]);
  });

  it("not once it has an answer, and not beside the first request", () => {
    expect(ask({ api: "ok" } as ServerStatus)[2]).toBe(false);
    expect(ask(undefined)[2]).toBe(false);
  });

  it("what it runs asks the server and keeps the answer", async () => {
    const [run] = ask(null);
    held.getStatus.mockResolvedValue({ api: "ok" });
    await run();
    expect(held.value).toEqual({ api: "ok" });
  });
});
