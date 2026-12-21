import { describe, expect, it, vi } from "vitest";
import { ApiError, type EditionDetail } from "@/lib/api";
import { START_HELD_WHY, START_LOADING, START_NONE, START_UNSURE } from "@/lib/words";
import {
  RUN_LOAD_MS,
  RUN_LOOK_MS,
  afterLook,
  afterStart,
  beforeFor,
  classifyFailure,
  holdsPaidButtons,
  loadOnce,
  lookOnce,
  newEditionIn,
  startNote,
  startRun,
  settledBy,
  startedSince,
  type Before,
  type PaidKind,
  type StartCheck,
} from "./startCheck";

const detail = (id: string, status: EditionDetail["status"] = "queued", job_id: string | null = "j1") => ({ id, status, job_id }) as unknown as EditionDetail;
const refused = (status: number) => new ApiError("The server said no.", status);
const gone = new ApiError("Can't reach PanelSummary.", 0);
const KINDS: PaidKind[] = ["generate", "continue", "resume", "retry", "approve", "redraw"];

/** Dependencies where every call is counted; `send` is a paid request. */
function deps(over: Partial<Record<"send" | "fetch" | "list", () => Promise<unknown>>> & { stale?: () => boolean } = {}) {
  const send = vi.fn(over.send ?? (async () => ({ edition: { id: "e2" }, job: null, already_running: false })));
  const fetchEdition = vi.fn(over.fetch ?? (async (id: string) => detail(id)));
  const list = vi.fn(over.list ?? (async () => [{ id: "e1" }]));
  const apply = vi.fn();
  const stale = over.stale ?? (() => false);
  return { send, fetch: fetchEdition, list, apply, stale };
}

describe("classifyFailure: what the server's answer proves", () => {
  it.each([400, 401, 403, 404, 409, 422, 429])("%i is a refusal: the server read the request and said no", (status) => {
    expect(classifyFailure(refused(status))).toEqual({ kind: "refused", status, reason: "The server said no." });
  });
  it.each([0, 500, 502, 503, 504, 408])("%i is no answer: it does not prove that nothing started", (status) => {
    expect(classifyFailure(refused(status))).toEqual({ kind: "no-answer" });
  });
  it("an answer that was not an ApiError (a broken body after an accepted request) is no answer", () => {
    expect(classifyFailure(new SyntaxError("Unexpected end of JSON input"))).toEqual({ kind: "no-answer" });
    expect(classifyFailure("boom")).toEqual({ kind: "no-answer" });
  });
});

describe("startRun: the paid request is sent once and its answer decides the message", () => {
  it("refused by the server: nothing is loaded and the reason is kept", async () => {
    const d = deps({ send: async () => { throw refused(422); } });
    expect(await startRun(d)).toEqual({ kind: "refused", status: 422, reason: "The server said no." });
    expect(d.fetch).not.toHaveBeenCalled();
    expect(d.apply).not.toHaveBeenCalled();
    expect(d.send).toHaveBeenCalledTimes(1);
  });
  it("accepted and loaded: the edition is applied once", async () => {
    const d = deps();
    expect(await startRun(d)).toEqual({ kind: "loaded", editionId: "e2" });
    expect(d.apply).toHaveBeenCalledTimes(1);
    expect(d.apply.mock.calls[0][0].id).toBe("e2");
    expect(d.send).toHaveBeenCalledTimes(1);
  });
  it("accepted and not loaded yet: the load failing does not change what the server said", async () => {
    const d = deps({ fetch: async () => { throw refused(500); } });
    expect(await startRun(d)).toEqual({ kind: "accepted-not-loaded", editionId: "e2" });
    expect(d.apply).not.toHaveBeenCalled();
    expect(d.send).toHaveBeenCalledTimes(1);
  });
  it("a load that is refused (404) is still accepted-not-loaded: the run was created", async () => {
    const d = deps({ fetch: async () => { throw refused(404); } });
    expect(await startRun(d)).toEqual({ kind: "accepted-not-loaded", editionId: "e2" });
  });
  it.each([0, 500, 504])("no answer (%i): nothing is claimed and nothing is loaded", async (status) => {
    const d = deps({ send: async () => { throw refused(status); } });
    expect(await startRun(d)).toEqual({ kind: "no-answer" });
    expect(d.fetch).not.toHaveBeenCalled();
    expect(d.send).toHaveBeenCalledTimes(1);
  });
  it("an accepted answer with no edition in it cannot be told from no answer", async () => {
    const d = deps({ send: async () => ({}) });
    expect(await startRun(d)).toEqual({ kind: "no-answer" });
  });
  it("a person who left during the request gets nothing: no load, no state change", async () => {
    const d = deps({ stale: () => true });
    expect(await startRun(d)).toEqual({ kind: "stale" });
    expect(d.fetch).not.toHaveBeenCalled();
    expect(d.apply).not.toHaveBeenCalled();
  });
  it("a person who left during the load gets nothing applied", async () => {
    let left = false;
    const d = deps({ fetch: async (id) => { left = true; return detail(id as string); }, stale: () => left });
    expect(await startRun(d)).toEqual({ kind: "stale" });
    expect(d.apply).not.toHaveBeenCalled();
  });
  it("a refusal that arrives after the person left is dropped too", async () => {
    let left = false;
    const d = deps({ send: async () => { left = true; throw refused(409); }, stale: () => left });
    expect(await startRun(d)).toEqual({ kind: "stale" });
  });
});

describe("what each button remembers from before the press", () => {
  const e = { id: "e1", status: "cancelled", job_id: "j1" } as const;
  it("Generate looks for any edition; Continue for one newer than the part it continues", () => {
    expect(beforeFor("generate", null)).toEqual({ mode: "new", newest: null });
    expect(beforeFor("continue", e)).toEqual({ mode: "new", newest: "e1" });
  });
  it.each(["resume", "retry", "approve", "redraw"] as const)("%s looks at the same edition: its job and its status", (kind) => {
    expect(beforeFor(kind, e)).toEqual({ mode: "same", editionId: "e1", jobId: "j1", status: "cancelled" });
  });
  it("a button that needs an edition has a fallback when the page has none (nothing to compare: a new one)", () => {
    expect(beforeFor("resume", null)).toEqual({ mode: "new", newest: null });
  });
});

describe("newEditionIn and startedSince: what counts as a run that started", () => {
  const nb: Extract<Before, { mode: "new" }> = { mode: "new", newest: "e1" };
  it("a list whose newest edition is the known one holds nothing new", () => {
    expect(newEditionIn(nb, [{ id: "e1" }])).toBeNull();
    expect(newEditionIn(nb, [])).toBeNull();
  });
  it("a list whose newest edition is another one holds the new edition", () => {
    expect(newEditionIn(nb, [{ id: "e2" }, { id: "e1" }])).toBe("e2");
    expect(newEditionIn({ mode: "new", newest: null }, [{ id: "e9" }])).toBe("e9");
  });
  const same = (status: EditionDetail["status"], jobId: string | null = "j1"): Extract<Before, { mode: "same" }> => ({ mode: "same", editionId: "e1", jobId, status });
  it("Resume (stopped, then queued) started; unchanged did not", () => {
    expect(startedSince(same("cancelled"), { status: "queued", job_id: "j2" })).toBe(true);
    expect(startedSince(same("cancelled"), { status: "cancelled", job_id: "j1" })).toBe(false);
  });
  it("Retry (finished with failures, then drawing) started; unchanged did not", () => {
    expect(startedSince(same("completed_with_failures"), { status: "drawing", job_id: "j2" })).toBe(true);
    expect(startedSince(same("completed_with_failures"), { status: "completed_with_failures", job_id: "j1" })).toBe(false);
  });
  it("Approve (waiting, then queued) started; still waiting did not", () => {
    expect(startedSince(same("awaiting_plan_review"), { status: "queued", job_id: "j2" })).toBe(true);
    expect(startedSince(same("awaiting_plan_review"), { status: "awaiting_plan_review", job_id: "j1" })).toBe(false);
  });
  it("Draw this page again (finished, then queued) started", () => {
    expect(startedSince(same("complete"), { status: "queued", job_id: "j2" })).toBe(true);
    expect(startedSince(same("complete"), { status: "complete", job_id: "j1" })).toBe(false);
  });
  it("a run that was made and already ended is still a run that started (its job changed)", () => {
    expect(startedSince(same("failed"), { status: "failed", job_id: "j2" })).toBe(true);
  });
});

describe("lookOnce: after no answer, find out", () => {
  const newMode = (looks = 0) => ({ before: { mode: "new", newest: "e1" } as Before, looks });
  const sameMode = (looks = 0) => ({ before: { mode: "same", editionId: "e1", jobId: "j1", status: "cancelled" } as Before, looks });

  it("no answer, then found: a new edition is loaded and drawn", async () => {
    const d = deps({ list: async () => [{ id: "e2" }, { id: "e1" }] });
    expect(await lookOnce(newMode(), d)).toEqual({ kind: "found-loaded", editionId: "e2" });
    expect(d.apply.mock.calls[0][0].id).toBe("e2");
  });
  it("found, but the edition cannot be loaded yet: the run exists, so the page says it started", async () => {
    const d = deps({ list: async () => [{ id: "e2" }], fetch: async () => { throw gone; } });
    expect(await lookOnce(newMode(), d)).toEqual({ kind: "found-not-loaded", editionId: "e2" });
    expect(d.apply).not.toHaveBeenCalled();
  });
  it("the first look finds nothing: ask once more after a poll interval, do not say so yet", async () => {
    const d = deps({ list: async () => [{ id: "e1" }] });
    expect(await lookOnce(newMode(0), d)).toEqual({ kind: "again", looks: 1 });
  });
  it("the second look finds nothing: now it can say so", async () => {
    const d = deps({ list: async () => [{ id: "e1" }] });
    expect(await lookOnce(newMode(1), d)).toEqual({ kind: "nothing" });
  });
  it("the list does not answer: still cannot tell, and the look does not count", async () => {
    const d = deps({ list: async () => { throw gone; } });
    expect(await lookOnce(newMode(1), d)).toEqual({ kind: "no-answer" });
    expect(d.apply).not.toHaveBeenCalled();
  });
  it("the list answers with an error (500): that is no answer either", async () => {
    const d = deps({ list: async () => { throw refused(500); } });
    expect(await lookOnce(newMode(1), d)).toEqual({ kind: "no-answer" });
  });
  it("same edition, run found: its fresh state is applied", async () => {
    const d = deps({ fetch: async () => detail("e1", "queued", "j2") });
    expect(await lookOnce(sameMode(), d)).toEqual({ kind: "found-loaded", editionId: "e1" });
    expect(d.apply.mock.calls[0][0].job_id).toBe("j2");
  });
  it("same edition, unchanged twice: nothing", async () => {
    const d = deps({ fetch: async () => detail("e1", "cancelled", "j1") });
    expect(await lookOnce(sameMode(0), d)).toEqual({ kind: "again", looks: 1 });
    expect(await lookOnce(sameMode(1), d)).toEqual({ kind: "nothing" });
  });
  it("same edition does not answer: no answer", async () => {
    const d = deps({ fetch: async () => { throw gone; } });
    expect(await lookOnce(sameMode(1), d)).toEqual({ kind: "no-answer" });
  });
  it("a person who left during the look gets no state change", async () => {
    let left = false;
    const d = deps({ list: async () => { left = true; return [{ id: "e2" }]; }, stale: () => left });
    expect(await lookOnce(newMode(), d)).toEqual({ kind: "stale" });
    expect(d.fetch).not.toHaveBeenCalled();
    expect(d.apply).not.toHaveBeenCalled();
  });
  it("never sends a paid request", async () => {
    const d = deps({ list: async () => [{ id: "e1" }] });
    await lookOnce(newMode(), d);
    await lookOnce(sameMode(), d);
    expect(d.send).not.toHaveBeenCalled();
  });
});

describe("loadOnce: accepted, still loading the edition", () => {
  it("applies the edition when it answers", async () => {
    const d = deps();
    expect(await loadOnce("e2", d)).toBe("loaded");
    expect(d.apply).toHaveBeenCalledTimes(1);
  });
  it("keeps waiting when it does not", async () => {
    const d = deps({ fetch: async () => { throw refused(503); } });
    expect(await loadOnce("e2", d)).toBe("waiting");
    expect(d.apply).not.toHaveBeenCalled();
  });
  it("applies nothing for a person who left", async () => {
    const d = deps({ stale: () => true });
    expect(await loadOnce("e2", d)).toBe("stale");
    expect(d.apply).not.toHaveBeenCalled();
  });
});

describe("what the page does with each outcome, for every paid button", () => {
  const before = (kind: PaidKind): Before => beforeFor(kind, { id: "e1", status: "cancelled", job_id: "j1" });

  it.each(KINDS)("%s refused: a refusal with the server's words, no check, buttons stay on", (kind) => {
    const r = afterStart({ kind: "refused", status: 409, reason: "No." }, kind, before(kind), 7);
    expect(r).toEqual({ refusal: { status: 409, reason: "No." }, check: null });
  });
  it.each(KINDS)("%s accepted and loaded: nothing to say, no check", (kind) => {
    expect(afterStart({ kind: "loaded", editionId: "e2" }, kind, before(kind), 7)).toEqual({ refusal: null, check: null });
  });
  it.each(KINDS)("%s accepted and not loaded: says it started, holds the paid buttons, keeps loading", (kind) => {
    const { refusal, check } = afterStart({ kind: "accepted-not-loaded", editionId: "e2" }, kind, before(kind), 7);
    expect(refusal).toBeNull();
    expect(check).toEqual({ id: 7, kind, phase: "loading", editionId: "e2" });
    expect(holdsPaidButtons(check)).toBe(true);
    expect(startNote(check)?.text).toBe(START_LOADING);
  });
  it.each(KINDS)("%s no answer: says it cannot tell, holds the paid buttons, looks", (kind) => {
    const { refusal, check } = afterStart({ kind: "no-answer" }, kind, before(kind), 7);
    expect(refusal).toBeNull();
    expect(check).toEqual({ id: 7, kind, phase: "looking", before: before(kind), looks: 0 });
    expect(holdsPaidButtons(check)).toBe(true);
    expect(startNote(check)?.text).toBe(START_UNSURE);
  });
  it.each(KINDS)("%s stale: the page is not touched", (kind) => {
    expect(afterStart({ kind: "stale" }, kind, before(kind), 7)).toEqual({ refusal: null, check: undefined });
  });

  const looking = (kind: PaidKind, looks = 0): Extract<StartCheck, { phase: "looking" }> => ({ id: 3, kind, phase: "looking", before: before(kind), looks });
  it.each(KINDS)("%s: found and loaded ends the check", (kind) => {
    expect(afterLook(looking(kind), { kind: "found-loaded", editionId: "e2" })).toBeNull();
  });
  it.each(KINDS)("%s: found, not loaded yet, becomes loading and says it started", (kind) => {
    const c = afterLook(looking(kind), { kind: "found-not-loaded", editionId: "e2" });
    expect(c).toEqual({ id: 3, kind, phase: "loading", editionId: "e2" });
    expect(startNote(c)?.text).toBe(START_LOADING);
  });
  it.each(KINDS)("%s: nothing yet keeps looking, and keeps the buttons off", (kind) => {
    const c = afterLook(looking(kind), { kind: "again", looks: 1 });
    expect(c).toEqual(looking(kind, 1));
    expect(holdsPaidButtons(c)).toBe(true);
  });
  it.each(KINDS)("%s: nothing after the second look says so and gives the buttons back", (kind) => {
    const c = afterLook(looking(kind, 1), { kind: "nothing" });
    expect(c).toEqual({ id: 3, kind, phase: "none", before: before(kind) });
    expect(holdsPaidButtons(c)).toBe(false);
    expect(startNote(c)?.text).toBe(START_NONE);
  });
  it.each(KINDS)("%s: the list does not answer: still cannot tell, buttons stay off", (kind) => {
    const c = afterLook(looking(kind, 1), { kind: "no-answer" });
    expect(c).toEqual(looking(kind, 1));
    expect(startNote(c)?.text).toBe(START_UNSURE);
    expect(holdsPaidButtons(c)).toBe(true);
  });
  it("a stale look leaves the check as it is", () => {
    expect(afterLook(looking("generate"), { kind: "stale" })).toBeUndefined();
  });

  // after "nothing" the page keeps looking now and then, so a run that was still being made does not stay unreported
  const none = (kind: PaidKind): Extract<StartCheck, { phase: "none" }> => ({ id: 3, kind, phase: "none", before: before(kind) });
  it.each(KINDS)("%s: after nothing, a run that turns up ends the message, and a later look that finds nothing changes nothing", (kind) => {
    expect(afterLook(none(kind), { kind: "found-loaded", editionId: "e2" })).toBeNull();
    expect(afterLook(none(kind), { kind: "found-not-loaded", editionId: "e2" })).toEqual({ id: 3, kind, phase: "loading", editionId: "e2" });
    for (const outcome of [{ kind: "nothing" }, { kind: "again", looks: 1 }, { kind: "no-answer" }] as const) expect(afterLook(none(kind), outcome)).toEqual(none(kind));
    expect(afterLook(none(kind), { kind: "stale" })).toBeUndefined();
  });
});

describe("settledBy: the page's own edition shows the run, so the check is over", () => {
  const e = (id: string, status: EditionDetail["status"], job_id: string | null) => ({ id, status, job_id });
  const looking = (kind: PaidKind): StartCheck => ({ id: 1, kind, phase: "looking", before: beforeFor(kind, { id: "e1", status: "cancelled", job_id: "j1" }), looks: 0 });
  it("Generate and Continue: an edition other than the known one ends the check, in any phase", () => {
    expect(settledBy(looking("generate"), e("e9", "queued", "j9"))).toBe(true);
    expect(settledBy({ ...looking("generate"), phase: "none" } as StartCheck, e("e9", "queued", "j9"))).toBe(true);
    expect(settledBy(looking("continue"), e("e1", "complete", "j1"))).toBe(false);
    expect(settledBy(looking("continue"), e("e2", "queued", "j2"))).toBe(true);
    expect(settledBy(looking("generate"), null)).toBe(false);
  });
  it("Resume, Retry, Approve, Redraw: the same edition with a new job, or now running, ends the check", () => {
    for (const kind of ["resume", "retry", "approve", "redraw"] as const) {
      expect(settledBy(looking(kind), e("e1", "cancelled", "j1"))).toBe(false);
      expect(settledBy(looking(kind), e("e1", "queued", "j2"))).toBe(true);
      expect(settledBy(looking(kind), e("e2", "queued", "j2"))).toBe(false);
    }
  });
  it("an edition the page could not load: it is settled when the page has it (a new-edition kind only: the others always have it)", () => {
    expect(settledBy({ id: 1, kind: "generate", phase: "loading", editionId: "e2" }, e("e2", "queued", "j2"))).toBe(true);
    expect(settledBy({ id: 1, kind: "generate", phase: "loading", editionId: "e2" }, null)).toBe(false);
    expect(settledBy({ id: 1, kind: "resume", phase: "loading", editionId: "e1" }, e("e1", "cancelled", "j1"))).toBe(false);
  });
  it("no check, nothing to settle", () => {
    expect(settledBy(null, e("e1", "queued", "j1"))).toBe(false);
  });
});

describe("the words", () => {
  const all = [START_LOADING, START_UNSURE, START_NONE, START_HELD_WHY];
  it("an accepted request never says it did not start or that nothing was spent", () => {
    for (const s of [START_LOADING, START_UNSURE, START_HELD_WHY]) {
      expect(s).not.toMatch(/did not start|not start|nothing was spent|no drawing has started/i);
    }
  });
  it("only the words after two empty looks say that nothing was found, and they say what was done", () => {
    expect(START_NONE).toMatch(/looked/i);
    expect(START_NONE).not.toMatch(/nothing was spent/i);
  });
  it("short, plain and without a figure of speech", () => {
    for (const s of all) expect(s.split(/[.!?]/).every((x) => x.trim().split(/\s+/).length <= 18)).toBe(true);
  });
  it("the polls are the page's own: 2 s to load an edition, 5 s to look for one", () => {
    expect(RUN_LOAD_MS).toBe(2000);
    expect(RUN_LOOK_MS).toBe(5000);
  });
  it("the paid buttons are held only while the page finds out", () => {
    expect(holdsPaidButtons(null)).toBe(false);
    expect(holdsPaidButtons({ id: 1, kind: "generate", phase: "none", before: { mode: "new", newest: null } })).toBe(false);
    expect(startNote(null)).toBeNull();
  });
});
