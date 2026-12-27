import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { KeepPrivate, KeepPrivateBody, type KeepPrivateProps } from "./KeepPrivate";

// What the switch shows between the answer to a save and the page's next look at the book.
const server = vi.hoisted(() => ({ save: async (next: string): Promise<unknown> => ({ visibility: next }), book: async (): Promise<unknown> => ({}) }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), setVisibility: (_: string, next: string) => server.save(next), getBook: () => server.book() }));

const ME: MeState = { status: "ready", user: { id: "u1", role: "member" } as MeUser, signup: "open", google: true, canMake: true, making: "open", canDelete: true, refresh: async () => {} };
const book = (visibility: "public" | "private"): KeepPrivateProps["book"] => ({ id: "b1", visibility, mine: true });

beforeEach(() => {
  Object.assign(server, { save: async (next: string) => ({ visibility: next }), book: async () => ({}) });
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  return () => vi.unstubAllGlobals();
});

function used(first: "public" | "private") {
  const told: string[] = [];
  const turning: unknown[] = [];
  const s = stage(KeepPrivate, { book: book(first), onChanged: (v: string) => told.push(v), onTurning: (to: unknown) => turning.push(to) } as KeepPrivateProps, [[MeContext, ME]]);
  const body = () => s.props(KeepPrivateBody)!;
  return {
    told,
    turning,
    body,
    async press(next: "public" | "private") {
      body().onChoose(next);
      await s.settle();
    },
    settle: s.settle,
    /** The page has looked again. */
    now: (visibility: "public" | "private") => s.again({ book: book(visibility) }),
  };
}

describe("what is on its way is told at the press, and its end with the answer", () => {
  it("a save that worked, one that was refused, and one whose answer was lost", async () => {
    const k = used("public");
    await k.press("private");
    expect(k.turning).toEqual(["private", undefined]);
    server.save = async () => Promise.reject(new ApiError("no", 409));
    await k.press("public");
    expect(k.turning.slice(2)).toEqual(["public", undefined]);
    server.save = async () => Promise.reject(new ApiError("no answer", 0));
    server.book = async () => ({ visibility: "private" });
    await k.press("public");
    expect(k.turning.slice(4)).toEqual(["public", undefined]);
  });

  it("two quick presses: it ends with the answer to the last one", async () => {
    const answers: (() => void)[] = [];
    server.save = (next) => new Promise((r) => answers.push(() => r({ visibility: next })));
    const k = used("public");
    await k.press("private");
    await k.press("public");
    answers[0]();
    await k.settle();
    expect(k.turning).toEqual(["private", "public"]);
    answers[1]();
    await k.settle();
    expect([k.turning, k.told]).toEqual([["private", "public", undefined], ["public"]]);
  });
});

describe("a saved choice stays where it is", () => {
  it("until the page knows it too, also when the page looks and does not know it yet", async () => {
    const k = used("public");
    await k.press("private");
    expect([k.told, k.body().visibility]).toEqual([["private"], "private"]);
    k.now("public"); // an answer from before the save
    expect(k.body().visibility).toBe("private");
    k.now("private");
    expect(k.body().visibility).toBe("private");
  });
  it("a second choice stays too, when the page comes to know the first one", async () => {
    const k = used("public");
    await k.press("private");
    await k.press("public");
    k.now("private");
    expect(k.body().visibility).toBe("public");
    k.now("public");
    k.now("private"); // in another tab
    expect(k.body().visibility).toBe("private");
  });
  it("and then the page has the word again: made public in another tab", async () => {
    const k = used("public");
    await k.press("private");
    k.now("private");
    k.now("public");
    expect(k.body().visibility).toBe("public");
  });
  it("what the server has after a lost answer stays in the same way, and a refusal goes back at once", async () => {
    const lost = used("private");
    server.save = async () => Promise.reject(new ApiError("no answer", 0));
    server.book = async () => ({ visibility: "private" });
    await lost.press("public");
    expect([lost.body().visibility, lost.body().error !== null]).toEqual(["private", true]);
    const refused = used("public");
    server.save = async () => Promise.reject(new ApiError("no", 409));
    await refused.press("private");
    expect([refused.told, refused.body().visibility]).toEqual([[], "public"]);
  });
});
