import { describe, expect, it, vi } from "vitest";
import { ApiError, type EditionDetail } from "@/lib/api";
import { START_LOADING, START_NONE, START_UNSURE } from "@/lib/words";
import { beforeFor, type StartCheck } from "@/components/book/startCheck";
import { runRetry, retryView } from "./retryCheck";

const detail = (id: string, status: EditionDetail["status"], job_id: string | null) => ({ id, status, job_id }) as unknown as EditionDetail;
const BEFORE = beforeFor("retry", { id: "e1", status: "completed_with_failures", job_id: "j1" });
const accepted = { edition: { id: "e1" }, job: null, already_running: false };

function deps(over: { send?: () => Promise<unknown>; fetch?: (id: string) => Promise<EditionDetail>; stale?: () => boolean } = {}) {
  return {
    send: vi.fn(over.send ?? (async () => accepted)),
    fetch: vi.fn(over.fetch ?? (async (id: string) => detail(id, "drawing", "j2"))),
    apply: vi.fn(),
    stale: over.stale ?? (() => false),
  };
}

const FALSE_WORDS = /did not start|could not be (started|resumed|drawn again)|nothing was (started|spent)|not started/i;

describe("runRetry: what the reader knows after Retry failed pages", () => {
  it("accepted and loaded: the run is drawn and nothing is said", async () => {
    const d = deps();
    const r = await runRetry("retry", BEFORE, 1, d);
    expect(r).toEqual({ stale: false, check: null, refusal: null });
    expect(d.apply).toHaveBeenCalledTimes(1);
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it("accepted, and the reload fails: the drawing has started, the reader loads it (START_LOADING), no error", async () => {
    const d = deps({ fetch: async () => Promise.reject(new ApiError("Can't reach PanelSummary.", 0)) });
    const r = await runRetry("retry", BEFORE, 7, d);
    expect(r).toEqual({ stale: false, check: { id: 7, kind: "retry", phase: "loading", editionId: "e1" }, refusal: null });
    const v = retryView((r as { check: StartCheck }).check, false, null);
    expect(v.note).toBe(START_LOADING);
    expect(v.held).toBe(true);
  });

  it.each([0, 500, 502, 504, 408])("a %i is no clear answer: the reader looks, and says START_UNSURE, not that nothing started", async (status) => {
    const d = deps({ send: async () => Promise.reject(new ApiError("Internal Server Error", status)) });
    const r = await runRetry("retry", BEFORE, 3, d);
    expect(r).toEqual({ stale: false, check: { id: 3, kind: "retry", phase: "looking", before: BEFORE, looks: 0 }, refusal: null });
    const v = retryView((r as { check: StartCheck }).check, false, null);
    expect(v.note).toBe(START_UNSURE);
    expect(v.held).toBe(true);
    expect(v.note).not.toMatch(FALSE_WORDS);
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it("an answer that is not an ApiError (a broken body) is no clear answer", async () => {
    const d = deps({ send: async () => Promise.reject(new SyntaxError("Unexpected end of JSON input")) });
    const r = await runRetry("retry", BEFORE, 3, d);
    expect(r).toMatchObject({ check: { phase: "looking" }, refusal: null });
  });

  it("an accepted answer with no edition in it cannot be told from no answer", async () => {
    const r = await runRetry("retry", BEFORE, 3, deps({ send: async () => ({}) }));
    expect(r).toMatchObject({ check: { phase: "looking" }, refusal: null });
  });

  it("a 422 with a reason is a refusal: the server's sentence, no check, nothing read", async () => {
    const d = deps({ send: async () => Promise.reject(new ApiError("This edition has no failed pages.", 422)) });
    const r = await runRetry("retry", BEFORE, 3, d);
    expect(r).toMatchObject({ stale: false, check: undefined });
    expect((r as { refusal: string }).refusal).toContain("This edition has no failed pages.");
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it("a refusal with a code says all there is to say: the server's sentence, and no 'Try again in a moment.'", async () => {
    for (const status of [409, 422]) {
      const d = deps({ send: async () => Promise.reject(new ApiError("Free manga rest on Sundays.", status, { code: "FREE_LATER_RULE" })), fetch: async (id) => detail(id, "completed_with_failures", "j1") });
      expect(await runRetry("retry", BEFORE, 3, d), String(status)).toMatchObject({ refusal: "Free manga rest on Sundays." });
    }
  });

  it("a 409 and a run found: the run is drawn, no refusal", async () => {
    const d = deps({ send: async () => Promise.reject(new ApiError("This edition is not waiting.", 409)) });
    const r = await runRetry("retry", BEFORE, 3, d);
    expect(r).toEqual({ stale: false, check: null, refusal: null });
    expect(d.apply).toHaveBeenCalledTimes(1);
    expect(d.send).toHaveBeenCalledTimes(1);
  });

  it("a 409 and a read that does not answer: cannot tell, so the reader looks and does not state the refusal", async () => {
    const d = deps({
      send: async () => Promise.reject(new ApiError("This edition is not waiting.", 409)),
      fetch: async () => Promise.reject(new ApiError("Can't reach PanelSummary.", 0)),
    });
    const r = await runRetry("retry", BEFORE, 3, d);
    expect(r).toMatchObject({ stale: false, check: { phase: "looking" }, refusal: null });
  });

  it("a 409 and a read that answers with no run: the server's sentence stands", async () => {
    const d = deps({
      send: async () => Promise.reject(new ApiError("This edition is not waiting.", 409)),
      fetch: async (id) => detail(id, "completed_with_failures", "j1"),
    });
    const r = await runRetry("retry", BEFORE, 3, d);
    expect((r as { refusal: string }).refusal).toContain("This edition is not waiting.");
  });

  it("the person left: nothing is applied and nothing is said", async () => {
    let gone = false;
    const d = deps({ send: async () => { gone = true; return accepted; }, stale: () => gone });
    expect(await runRetry("retry", BEFORE, 3, d)).toEqual({ stale: true });
    expect(d.apply).not.toHaveBeenCalled();
  });
});

describe("retryView: Retry is off, with the reason, while the reader does not know", () => {
  const looking: StartCheck = { id: 1, kind: "retry", phase: "looking", before: BEFORE, looks: 0 };
  const none: StartCheck = { id: 1, kind: "retry", phase: "none", before: BEFORE };

  it("no check, nothing sent: Retry is on and says nothing", () => {
    expect(retryView(null, false, null)).toEqual({ held: false, note: null, refusal: null });
  });
  it("a request is out: Retry is off", () => {
    expect(retryView(null, true, null).held).toBe(true);
  });
  it("looking: off, with START_UNSURE, and a refusal of an earlier press is not shown in its place", () => {
    expect(retryView(looking, false, "Drawing could not be resumed.")).toEqual({ held: true, note: START_UNSURE, refusal: null });
  });
  it("after two empty looks: Retry is on again, START_NONE says so, and nothing says the press failed", () => {
    expect(retryView(none, false, null)).toEqual({ held: false, note: START_NONE, refusal: null });
  });
  it("a refusal shows when no check holds the button", () => {
    expect(retryView(null, false, "Drawing could not be resumed. No.")).toEqual({ held: false, note: null, refusal: "Drawing could not be resumed. No." });
  });
});
