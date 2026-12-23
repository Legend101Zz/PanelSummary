import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FreeState, MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { useFree } from "./useFree";

// The hook on a stage: which of two answers counts, and what an answer about somebody else does.
const server = vi.hoisted(() => ({ asked: [] as { answer: (a: unknown) => void; fail: () => void }[] }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getMe: () => new Promise((answer, fail) => server.asked.push({ answer, fail: () => fail(new Error("no answer")) })),
}));

const free = (left: number): FreeState => ({ limit: 10, used: 10 - left, left, goes_on_left: 5, resets_at: "2099-01-01T00:00:00Z" });
const user = (id: string, role: "owner" | "member" = "member") => ({ id, role }) as MeUser;
const member: MeUser = user("u1");
const on = (over: Partial<MeState> = {}) => {
  const refresh = vi.fn(async () => {});
  const me: MeState = { status: "ready", user: member, signup: "open", google: true, canMake: true, making: "open", canDelete: true, refresh, ...over };
  let hook = {} as ReturnType<typeof useFree>;
  const Page = () => ((hook = useFree(true, false)), null);
  const s = stage(Page, {}, [[MeContext, me]]);
  return { ...s, refresh, ask: () => hook.ask(), left: () => hook.state?.left ?? null };
};

beforeEach(() => {
  server.asked = [];
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  return () => vi.unstubAllGlobals();
});

describe("useFree", () => {
  it("an old answer that comes last does not take the place of a newer one, and an old failure is not asked about again", async () => {
    const later = vi.fn(() => 0); // the timer that asks again after a failure
    (window as { setTimeout: unknown }).setTimeout = later;
    const { ask, left, settle } = on();
    ask();
    ask();
    const [first, second, third] = server.asked; // the first was asked when the page opened
    third.answer({ user: member, free: free(3) });
    await settle();
    expect(left()).toBe(3);
    first.answer({ user: member, free: free(9) });
    second.fail();
    await settle();
    expect(left()).toBe(3);
    expect(later).not.toHaveBeenCalled();
    ask();
    server.asked.at(-1)!.fail(); // the newest question fails: that one is
    await settle();
    expect(left()).toBe(3);
    expect(later).toHaveBeenCalled();
  });
  it("the answer names another person than the page: the page asks who is signed in again", async () => {
    // the site owner has signed in in another tab: with the old answer they would be told that making is closed; and nobody is signed in any more
    for (const now of [user("u2", "owner"), user("u2"), null]) {
      const { refresh, settle } = on();
      server.asked.at(-1)!.answer({ user: now, free: null });
      await settle();
      expect(refresh, JSON.stringify(now)).toHaveBeenCalledTimes(1);
    }
  });
  it("the same person, an old answer and a failed question ask nothing more", async () => {
    const { refresh, ask, settle } = on();
    ask();
    const [first, second] = server.asked;
    second.answer({ user: member, free: free(3) });
    first.answer({ user: user("u2", "owner"), free: null });
    await settle();
    ask();
    server.asked.at(-1)!.fail();
    await settle();
    expect(refresh).not.toHaveBeenCalled();
  });
});
