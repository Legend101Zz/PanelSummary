import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { classifyFailure } from "@/components/book/startCheck";
import type { Ready } from "./RelayProvider";
import { sendWith } from "./sendWith";

const OWN = { lane: "own_key", pair: "minimax-flash" } as const;
const STARTED = { edition: { id: "e1", book_id: "b1" } };
const relay = (ready: Ready) => ({ ready: vi.fn(async () => ready), start: vi.fn() });

describe("sendWith: a paid request, and who pays for it", () => {
  it("on the person's own key it waits for the socket, and then this tab draws the run", async () => {
    let open!: (r: Ready) => void;
    const line = { ready: vi.fn(() => new Promise<Ready>((done) => (open = done))), start: vi.fn() };
    const send = vi.fn(async () => STARTED);
    const sent = sendWith(line, OWN, send);
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    open("open");
    await expect(sent).resolves.toBe(STARTED);
    expect(line.start).toHaveBeenCalledWith({ edition_id: "e1", book_id: "b1" });
  });

  it("sends nothing without a key, a line or the person, and says why: it counts as refused", async () => {
    const all = [
      ["no-key", "NO_KEY_HERE", /There is no key in this browser/],
      ["no-line", "NOT_CONNECTED", /could not connect to PanelSummary, so nothing was started/],
      ["no-answer", "NOT_CONNECTED", /^PanelSummary did not answer, so nothing was started/],
      ["gone", "SIGNED_OUT", /not signed in here any more, so nothing was started/],
      ["other", "SIGNED_OUT", /^Someone else is signed in here now, so nothing was started\. Load this page again\.$/],
    ] as const;
    for (const [ready, code, words] of all) {
      const send = vi.fn();
      const failure = await sendWith(relay(ready), OWN, send).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(ApiError);
      expect(failure).toMatchObject({ code, message: expect.stringMatching(words) });
      expect(classifyFailure(failure).kind).toBe("refused");
      expect(send).not.toHaveBeenCalled();
    }
  });

  it("any other request goes out at once, and the line has nothing to do with it", async () => {
    for (const who of [undefined, { lane: "free" }, { lane: "owner" }] as const) {
      const line = relay("no-line");
      await expect(sendWith(line, who, async () => STARTED)).resolves.toBe(STARTED);
      expect([line.ready.mock.calls.length, line.start.mock.calls.length]).toEqual([0, 0]);
    }
  });

  it("a refusal of the server comes through, and no run is told", async () => {
    const line = relay("open");
    const no = new ApiError("Another manga is being drawn.", 409, { code: "ONE_RUN" });
    await expect(sendWith(line, OWN, async () => Promise.reject(no))).rejects.toBe(no);
    expect(line.start).not.toHaveBeenCalled();
  });
});
