import { describe, expect, it } from "vitest";
import type { EditionDetail } from "@/lib/api";
import { editionReads } from "./editionReads";

/** Reads whose answers the test sends one by one, in the order it wants. */
function held() {
  const waiting: { id: string; answer: (status: EditionDetail["status"]) => void; fail: () => void }[] = [];
  const reads = editionReads((id) => new Promise((resolve, reject) => waiting.push({ id, answer: (status) => resolve({ id, status } as EditionDetail), fail: () => reject(new Error("down")) })));
  /** What the page shows: an answer goes on it only when the reads take it. */
  let page: string | null = null;
  const ask = (id: string) => {
    const at = waiting.length;
    const done = reads.read(id).then(
      (e) => {
        if (reads.take(e)) page = `${e.id} ${e.status}`;
      },
      () => undefined,
    );
    return { answer: async (status: EditionDetail["status"]) => (waiting[at].answer(status), await done), fail: async () => (waiting[at].fail(), await done) };
  };
  return { reads, ask, page: () => page };
}

describe("editionReads: an answer older than the newest one on the page is dropped", () => {
  it("Stop, then Resume: the slow read after Stop cannot bring the stopped state back", async () => {
    const h = held();
    await h.ask("e1").answer("drawing");
    const afterStop = h.ask("e1");
    await h.ask("e1").answer("cancelled"); // the poll
    await h.ask("e1").answer("drawing"); // the read after Resume
    await afterStop.answer("cancelled");
    expect(h.page()).toBe("e1 drawing");
  });
  it("answers in their order all go on the page", async () => {
    const h = held();
    for (const status of ["queued", "planning", "drawing", "complete"] as const) {
      await h.ask("e1").answer(status);
      expect(h.page()).toBe(`e1 ${status}`);
    }
  });
  it("a read that failed changes nothing: the next answer counts, and one asked for before it still counts", async () => {
    const h = held();
    const first = h.ask("e1");
    await h.ask("e1").fail();
    await first.answer("drawing");
    expect(h.page()).toBe("e1 drawing");
  });
  it("the next part: it comes on the page also when part 1 was read again meanwhile, and a late read of part 1 cannot take it off", async () => {
    const h = held();
    await h.ask("e1").answer("complete");
    const late = h.ask("e1");
    const next = h.ask("e2");
    await h.ask("e1").answer("complete");
    await next.answer("queued");
    expect(h.page()).toBe("e2 queued");
    await late.answer("complete");
    expect(h.page()).toBe("e2 queued");
  });
  it("two first loads (Try again): the newer one wins in either order", async () => {
    for (const oldFirst of [true, false]) {
      const h = held();
      const first = h.ask("e1");
      const again = h.ask("e2");
      if (oldFirst) await first.answer("complete");
      await again.answer("complete");
      if (!oldFirst) await first.answer("complete");
      expect(h.page()).toBe("e2 complete");
    }
  });
  it("after the server answered a write, a read asked for before that is old; one asked for after it counts", async () => {
    const h = held();
    await h.ask("e1").answer("drawing");
    const before = h.ask("e1");
    h.reads.fence();
    await before.answer("complete");
    expect(h.page()).toBe("e1 drawing");
    await h.ask("e1").answer("cancelled");
    expect(h.page()).toBe("e1 cancelled");
  });
  it("an edition that was not read here (another book's page) is not taken", () => {
    expect(held().reads.take({ id: "e1", status: "complete" } as EditionDetail)).toBe(false);
  });
});
