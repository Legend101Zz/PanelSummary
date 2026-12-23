import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeedAnswer, FeedItem } from "@/lib/api";
import { stage } from "@/lib/testing/stage";
import { ASKS_FOR_ONE_NEED, useFeed } from "./useFeed";

// The list behind the feed screen on a stage: what it asks the server, and what it holds after each answer.
type Ask = { cursor?: string; start?: string };
const server = vi.hoisted(() => ({ asked: [] as unknown[], answer: (async () => ({})) as (ask: never) => Promise<unknown> }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), getFeed: (ask: Ask) => (server.asked.push(ask), server.answer(ask as never)) }));

const item = (id: string) => ({ book_id: id, edition_id: `e-${id}`, pages: [1] }) as unknown as FeedItem;
const says = (list: string[], next: string | null = null, newer = false): FeedAnswer => ({ items: list.map(item), next_cursor: next, has_newer: newer });
/** Answers in this order; an Error is a request that failed. */
const answers = (...list: (FeedAnswer | Error)[]) => {
  server.answer = async () => {
    const next = list.shift();
    if (!next) throw new Error("asked too often");
    if (next instanceof Error) throw next;
    return next;
  };
};
const open = async (start: string | null = null) => {
  let feed = undefined as unknown as ReturnType<typeof useFeed>;
  const s = stage(() => ((feed = useFeed()), null), {});
  feed.open(start);
  await s.settle();
  return { now: () => ({ ids: feed.items.map((i) => i.book_id), cursor: feed.cursor, hasNewer: feed.hasNewer, state: feed.state }), feed: () => feed, settle: s.settle };
};
beforeEach(() => void (server.asked = []));

describe("useFeed", () => {
  it("opens at the top, or at the book of the address", async () => {
    answers(says(["a", "b"], "n1"));
    expect((await open()).now()).toEqual({ ids: ["a", "b"], cursor: "n1", hasNewer: false, state: "rest" });
    answers(says(["c", "d"], null, true));
    expect((await open("c")).now()).toEqual({ ids: ["c", "d"], cursor: null, hasNewer: true, state: "rest" });
    expect(server.asked).toEqual([{}, { start: "c" }]);
  });

  it("puts the next answer after the first one, no book twice, and keeps what the first said about newer ones", async () => {
    answers(says(["a", "b"], "n1", true), says(["b", "c"], null, false));
    const s = await open("a");
    s.feed().more();
    await s.settle();
    expect(s.now()).toEqual({ ids: ["a", "b", "c"], cursor: null, hasNewer: true, state: "rest" });
    expect(server.asked[1]).toEqual({ cursor: "n1" });
  });

  it("asks once, however often it is told to while an answer is out", async () => {
    answers(says(["a"], "n1"), says(["b"], "n2"));
    const s = await open();
    s.feed().more();
    s.feed().more();
    await s.settle();
    expect(server.asked).toHaveLength(2);
    expect(s.now().ids).toEqual(["a", "b"]);
  });

  it("asks nothing when there is nothing after this", async () => {
    answers(says(["a"]));
    const s = await open();
    s.feed().more();
    await s.settle();
    expect(server.asked).toHaveLength(1);
  });

  it("goes on by itself when an answer brings nothing to show but there is more after it", async () => {
    answers(says(["a"], "n1"), says([], "n2"), says(["a"], "n3"), says(["b"], "n4"));
    const s = await open();
    s.feed().more();
    await s.settle();
    expect(s.now()).toMatchObject({ ids: ["a", "b"], cursor: "n4", state: "rest" });
    expect(server.asked.slice(1)).toEqual([{ cursor: "n1" }, { cursor: "n2" }, { cursor: "n3" }]);
  });

  it("stops after five answers with nothing in them, says so, and Try again goes on from there", async () => {
    answers(says(["a"], "n0"), ...[1, 2, 3, 4, 5].map((n) => says([], `n${n}`)), says(["b"]));
    const s = await open();
    s.feed().more();
    await s.settle();
    expect(ASKS_FOR_ONE_NEED).toBe(5);
    expect(server.asked).toHaveLength(6);
    expect(s.now()).toMatchObject({ ids: ["a"], cursor: "n5", state: "failed" });
    s.feed().retry();
    await s.settle();
    expect(server.asked[6]).toEqual({ cursor: "n5" });
    expect(s.now()).toMatchObject({ ids: ["a", "b"], state: "rest" });
  });

  it("keeps what it has when the next ones do not load, and asks for the same ones again", async () => {
    answers(says(["a"], "n1"), new Error("offline"), says(["b"]));
    const s = await open();
    s.feed().more();
    await s.settle();
    expect(s.now()).toMatchObject({ ids: ["a"], state: "failed" });
    s.feed().more(); // the person moves about: only Try again asks again
    await s.settle();
    expect(server.asked).toHaveLength(2);
    s.feed().retry();
    await s.settle();
    expect(server.asked[2]).toEqual({ cursor: "n1" });
    expect(s.now()).toMatchObject({ ids: ["a", "b"], state: "rest" });
  });

  it("a feed that did not open is asked for again at the same book", async () => {
    answers(new Error("offline"), says(["c"]));
    const s = await open("c");
    expect(s.now()).toMatchObject({ ids: [], state: "failed" });
    s.feed().retry();
    await s.settle();
    expect(server.asked).toEqual([{ start: "c" }, { start: "c" }]);
    expect(s.now().ids).toEqual(["c"]);
  });

  it("an answer that comes after the feed was opened anew is not shown", async () => {
    let late!: (a: FeedAnswer) => void;
    answers(says(["a"], "n1"));
    const s = await open("a");
    server.answer = () => new Promise((r) => (late = r as never));
    s.feed().more();
    await s.settle();
    answers(says(["x", "y"]));
    s.feed().open(null);
    await s.settle();
    late(says(["b"]));
    await s.settle();
    expect(s.now()).toEqual({ ids: ["x", "y"], cursor: null, hasNewer: false, state: "rest" });
  });
});
