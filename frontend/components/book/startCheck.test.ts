import { describe, expect, it, vi } from "vitest";
import { ApiError, type EditionDetail } from "@/lib/api";
import { PAID_LINE_MS } from "@/components/ui/paidGuard";
import { START_BAR_FOUND, START_BAR_LOADING, START_BAR_NONE, START_BAR_UNSURE, START_FOUND, START_LOADING, START_NONE, START_UNSURE } from "@/lib/words";
import {
  RUN_LOAD_MS,
  RESULT_LINE_MS,
  RUN_LOOK_MS,
  afterEdition,
  afterLoad,
  afterLook,
  afterStart,
  barResultUp,
  beforeFor,
  classifyFailure,
  discountEarlyLook,
  holdsPaidButtons,
  loadOnce,
  lookOnce,
  newEditionIn,
  refusalsShown,
  runFound,
  saidByCheck,
  settleRefusal,
  startBarLine,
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

  it.each(KINDS)("%s refused: a refusal with the server's words, and the check an earlier press left open stays as it is", (kind) => {
    const r = afterStart({ kind: "refused", status: 409, reason: "No." }, kind, before(kind), 7);
    expect(r).toEqual({ refusal: { status: 409, reason: "No." }, check: undefined });
  });
  it("a refused Continue with the newer part on the page: the refusal is said, and a check an earlier press left open is over (the page has what it looked for)", () => {
    const o = afterStart({ kind: "refused", status: 409, reason: "The server said no.", newerShown: true }, "continue", beforeFor("continue", { id: "e1", status: "complete", job_id: "j1" }), 7);
    expect(o).toEqual({ refusal: { status: 409, reason: "The server said no.", newerShown: true }, check: null });
  });
  it.each(KINDS)("%s: a run that was going when the press was refused is drawn, with no refusal", (kind) => {
    expect(afterStart({ kind: "running", editionId: "e2", loaded: true }, kind, before(kind), 7)).toEqual({ refusal: null, check: null });
    expect(afterStart({ kind: "running", editionId: "e2", loaded: false }, kind, before(kind), 7)).toEqual({ refusal: null, check: { id: 7, kind, phase: "loading", editionId: "e2" } });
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
  it.each(KINDS)("%s refused with a 409 whose read got no answer: the same as no answer, a check that looks with the same before, and no refusal", (kind) => {
    const { refusal, check } = afterStart({ kind: "unsure" }, kind, before(kind), 7);
    expect(refusal).toBeNull();
    expect(check).toEqual({ id: 7, kind, phase: "looking", before: before(kind), looks: 0 });
    expect(holdsPaidButtons(check)).toBe(true);
    expect(startNote(check)?.text).toBe(START_UNSURE);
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

describe("a run that was found ends every refusal of a paid press (one rule, whichever way the check ends)", () => {
  const before = (kind: PaidKind): Before => beforeFor(kind, { id: "e1", status: "cancelled", job_id: "j1" });
  const looking = (kind: PaidKind): Extract<StartCheck, { phase: "looking" }> => ({ id: 3, kind, phase: "looking", before: before(kind), looks: 1 });
  const none = (kind: PaidKind): Extract<StartCheck, { phase: "none" }> => ({ id: 3, kind, phase: "none", before: before(kind) });
  it("runFound: a check that is over (null) or that loads an accepted run says a run exists; the others do not", () => {
    expect(runFound(null)).toBe(true);
    expect(runFound({ id: 1, kind: "retry", phase: "loading", editionId: "e" })).toBe(true);
    expect(runFound({ id: 1, kind: "found", phase: "loading", editionId: "e" })).toBe(true);
    expect(runFound(undefined)).toBe(false);
    expect(runFound(looking("retry"))).toBe(false);
    expect(runFound(none("retry"))).toBe(false);
  });
  it.each(KINDS)("%s: every way a check can end in a run is a found run: the look (loaded or not), the page's own edition, the read after a 409, the answer", (kind) => {
    // afterLook, from the looking and from the none phase
    for (const c of [looking(kind), none(kind)]) {
      expect(runFound(afterLook(c, { kind: "found-loaded", editionId: "e2" }))).toBe(true);
      expect(runFound(afterLook(c, { kind: "found-not-loaded", editionId: "e2" }))).toBe(true);
      for (const o of [{ kind: "again", looks: 1 }, { kind: "nothing" }, { kind: "no-answer" }, { kind: "stale" }] as const) expect(runFound(afterLook(c, o))).toBe(false);
    }
    // the page's own edition: the helper the page's effect uses ends the check with null when the edition shows the run
    const open = looking(kind);
    const edition = open.before.mode === "new" ? { id: "e2", status: "queued" as const, job_id: "j2" } : { id: "e1", status: "queued" as const, job_id: "j2" };
    expect(settledBy(open, edition)).toBe(true);
    expect(runFound(afterEdition(open, edition))).toBe(true);
    // an edition that shows nothing new (Generate has none to compare with: any edition is new to it)
    if (kind !== "generate") expect(afterEdition(open, { id: "e1", status: "cancelled" as const, job_id: "j1" })).toBeUndefined();
    expect(afterEdition(null, edition)).toBeUndefined();
    // loadNow: a loading check whose edition loaded is over; one that did not load, or the person left, is left as it is
    const loading: Extract<StartCheck, { phase: "loading" }> = { id: 3, kind, phase: "loading", editionId: "e2" };
    expect(runFound(afterLoad(loading, "loaded"))).toBe(true);
    expect(afterLoad(loading, "waiting")).toBeUndefined();
    expect(afterLoad(loading, "stale")).toBeUndefined();
    // the read after a 409 and the answer itself
    expect(runFound(afterStart({ kind: "running", editionId: "e2", loaded: true }, kind, before(kind), 7).check)).toBe(true);
    expect(runFound(afterStart({ kind: "running", editionId: "e2", loaded: false }, kind, before(kind), 7).check)).toBe(true);
    expect(runFound(afterStart({ kind: "loaded", editionId: "e2" }, kind, before(kind), 7).check)).toBe(true);
    expect(runFound(afterStart({ kind: "accepted-not-loaded", editionId: "e2" }, kind, before(kind), 7).check)).toBe(true);
    // what is no proof of a run
    expect(runFound(afterStart({ kind: "refused", status: 409, reason: "No." }, kind, before(kind), 7).check)).toBe(false);
    expect(runFound(afterStart({ kind: "no-answer" }, kind, before(kind), 7).check)).toBe(false);
    expect(runFound(afterStart({ kind: "unsure" }, kind, before(kind), 7).check)).toBe(false);
    expect(runFound(afterStart({ kind: "stale" }, kind, before(kind), 7).check)).toBe(false);
  });
});

describe("the run watch's check ends the same way", () => {
  const found: Extract<StartCheck, { phase: "loading" }> = { id: 5, kind: "found", phase: "loading", editionId: "e2" };
  it("its edition loading, or the page showing that edition, ends it as a found run", () => {
    expect(runFound(afterLoad(found, "loaded"))).toBe(true);
    expect(runFound(afterEdition(found, { id: "e2", status: "complete", job_id: "j" }))).toBe(true);
    expect(afterEdition(found, { id: "e1", status: "complete", job_id: "j" })).toBeUndefined();
  });
});

describe("what the check's live region says", () => {
  it("is the note's words, and nothing while a refusal is on the screen in the note's place (an old sentence is not read out again)", () => {
    expect(saidByCheck({ tone: "info", text: START_NONE }, false)).toBe(START_NONE);
    expect(saidByCheck({ tone: "info", text: START_NONE }, true)).toBeNull();
    expect(saidByCheck({ tone: "wait", text: START_UNSURE }, true)).toBeNull();
    expect(saidByCheck(null, false)).toBeNull();
  });
});

describe("while a check holds the page, its words show and the refusals wait", () => {
  it("refusals show with no check and after two empty looks; they wait while the page is loading or looking (the buttons point at the note)", () => {
    expect(refusalsShown(null)).toBe(true);
    expect(refusalsShown({ id: 1, kind: "retry", phase: "none", before: { mode: "new", newest: null } })).toBe(true);
    expect(refusalsShown({ id: 1, kind: "retry", phase: "looking", before: { mode: "new", newest: null }, looks: 0 })).toBe(false);
    expect(refusalsShown({ id: 1, kind: "retry", phase: "loading", editionId: "e" })).toBe(false);
    expect(refusalsShown({ id: 1, kind: "found", phase: "loading", editionId: "e" })).toBe(false);
  });
  it("refusalsShown is false exactly when the paid buttons are held by the check (so the note is there for them to point at)", () => {
    const checks: (StartCheck | null)[] = [
      null,
      { id: 1, kind: "generate", phase: "none", before: { mode: "new", newest: null } },
      { id: 1, kind: "generate", phase: "looking", before: { mode: "new", newest: null }, looks: 1 },
      { id: 1, kind: "generate", phase: "loading", editionId: "e" },
    ];
    for (const c of checks) expect(refusalsShown(c)).toBe(!holdsPaidButtons(c));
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
  it("Approve: a plan that was stopped meanwhile answers the question too, in the page's own edition and in a look: nothing started and nothing can", async () => {
    const before = beforeFor("approve", { id: "e1", status: "awaiting_plan_review", job_id: "j1" });
    for (const phase of ["looking", "none"] as const) {
      const c = { id: 1, kind: "approve", phase, before, looks: 0 } as StartCheck;
      expect(settledBy(c, e("e1", "cancelled", "j1"))).toBe(true);
      expect(settledBy(c, e("e1", "awaiting_plan_review", "j1"))).toBe(false);
    }
    const d = deps({ fetch: async () => detail("e1", "cancelled", "j1") });
    expect(await lookOnce({ before, looks: 0 }, d)).toEqual({ kind: "found-loaded", editionId: "e1" });
    expect(d.apply).toHaveBeenCalledTimes(1);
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

describe("one paid request at a time, whichever button", () => {
  it("a request that is out holds every paid button, before any check exists", () => {
    expect(holdsPaidButtons(null, "retry")).toBe(true);
    expect(holdsPaidButtons(null, null)).toBe(false);
    expect(holdsPaidButtons({ id: 1, kind: "generate", phase: "none", before: { mode: "new", newest: null } }, "redraw")).toBe(true);
  });
  it("a check holds them with or without a request out", () => {
    expect(holdsPaidButtons({ id: 1, kind: "resume", phase: "loading", editionId: "e1" }, null)).toBe(true);
  });
});

describe("settleRefusal: a 409 proves only that this press started nothing", () => {
  const nb: Before = { mode: "new", newest: "e1" };
  const sb: Before = { mode: "same", editionId: "e1", jobId: "j1", status: "awaiting_plan_review" };
  it("any other refusal is the refusal, and nothing is asked", async () => {
    const d = deps({ list: async () => [{ id: "e2" }] });
    for (const status of [400, 401, 403, 404, 422]) expect(await settleRefusal(status, nb, d)).toEqual({ kind: "refusal" });
    expect(d.list).not.toHaveBeenCalled();
    expect(d.fetch).not.toHaveBeenCalled();
  });
  it("409 and a run is going (Approve: the edition has a new job): it is drawn and there is no refusal", async () => {
    const d = deps({ fetch: async () => detail("e1", "queued", "j2") });
    expect(await settleRefusal(409, sb, d)).toEqual({ kind: "running", editionId: "e1", loaded: true });
    expect(d.apply.mock.calls[0][0].job_id).toBe("j2");
  });
  const first: Before = { mode: "new", newest: null };
  it("409 and the page had no edition (Generate): the one in the list is drawn and there is no refusal", async () => {
    const d = deps({ list: async () => [{ id: "e2" }, { id: "e1" }] });
    expect(await settleRefusal(409, first, d)).toEqual({ kind: "running", editionId: "e2", loaded: true });
  });
  it("409 and the run cannot be loaded yet: it is running, the page says so", async () => {
    const d = deps({ list: async () => [{ id: "e2" }], fetch: async () => { throw gone; } });
    expect(await settleRefusal(409, first, d)).toEqual({ kind: "running", editionId: "e2", loaded: false });
  });
  it.each(["complete", "failed", "cancelled", "drawing"] as const)("Continue, 409, and the book has a newer part (%s): the page has it now and the refusal stands, because this press started nothing", async (status) => {
    const d = deps({ list: async () => [{ id: "e3" }, { id: "e2" }, { id: "e1" }], fetch: async () => detail("e3", status, "j3") });
    expect(await settleRefusal(409, nb, d)).toEqual({ kind: "refusal", newerShown: true });
    expect(d.apply.mock.calls.map(([e]) => e.id)).toEqual(["e3"]);
  });
  it("Continue, 409, and the newer part cannot be read, or the list cannot: the refusal stands and nothing says that a newer part is shown or that a drawing started", async () => {
    const noPart = deps({ list: async () => [{ id: "e2" }], fetch: async () => { throw gone; } });
    expect(await settleRefusal(409, nb, noPart)).toEqual({ kind: "refusal", newerShown: false });
    const noList = deps({ list: async () => { throw refused(503); } });
    expect(await settleRefusal(409, nb, noList)).toEqual({ kind: "refusal", newerShown: false });
    const nothingNewer = deps({ list: async () => [{ id: "e1" }] });
    expect(await settleRefusal(409, nb, nothingNewer)).toEqual({ kind: "refusal", newerShown: false });
    for (const d of [noPart, noList, nothingNewer]) expect(d.apply).not.toHaveBeenCalled();
  });
  it("409 because the plan was stopped meanwhile (a Stop with no answer, another tab): the page shows the stopped plan instead of offering it again", async () => {
    const d = deps({ fetch: async () => detail("e1", "cancelled", "j1") });
    expect(await settleRefusal(409, beforeFor("approve", { id: "e1", status: "awaiting_plan_review", job_id: "j1" }), d)).toEqual({ kind: "running", editionId: "e1", loaded: true });
    expect(d.apply.mock.calls[0][0].status).toBe("cancelled");
  });
  it("409 and nothing is going: the refusal stands (read once)", async () => {
    const d = deps({ fetch: async () => detail("e1", "awaiting_plan_review", "j1") });
    expect(await settleRefusal(409, sb, d)).toEqual({ kind: "refusal" });
    expect(d.fetch).toHaveBeenCalledTimes(1);
  });
  it("409 and nothing is going: the edition that was read for it goes on the page (it is newer than the one the page holds)", async () => {
    const read = detail("e1", "awaiting_plan_review", "j1");
    const d = deps({ fetch: async () => read });
    await settleRefusal(409, sb, d);
    expect(d.apply.mock.calls).toEqual([[read]]);
  });
  it("409 and the read does not answer: it cannot be told, so it is not stated as a refusal (a run may be going)", async () => {
    const same = deps({ fetch: async () => { throw gone; } });
    expect(await settleRefusal(409, sb, same)).toEqual({ kind: "unsure" });
    const fresh = deps({ list: async () => { throw refused(503); } });
    expect(await settleRefusal(409, first, fresh)).toEqual({ kind: "unsure" });
    expect(same.fetch).toHaveBeenCalledTimes(1);
    expect(fresh.list).toHaveBeenCalledTimes(1);
  });
  it("409 and the person left while the read was out: nothing, not even unsure", async () => {
    const d = deps({ fetch: async () => { throw gone; }, stale: () => true });
    expect(await settleRefusal(409, sb, d)).toEqual({ kind: "stale" });
  });
  it("409 and the person left: nothing", async () => {
    const d = deps({ list: async () => [{ id: "e2" }], stale: () => true });
    expect(await settleRefusal(409, nb, d)).toEqual({ kind: "stale" });
    expect(d.apply).not.toHaveBeenCalled();
  });
});

describe("discountEarlyLook: a look is the second one only a full poll interval after the last counted one", () => {
  it("nothing found less than RUN_LOOK_MS after the last counted look is not a look", () => {
    expect(discountEarlyLook({ kind: "nothing" }, 1, 865)).toEqual({ kind: "again", looks: 1 });
    expect(discountEarlyLook({ kind: "nothing" }, 1, RUN_LOOK_MS - 1)).toEqual({ kind: "again", looks: 1 });
  });
  it("nothing found a full interval later counts", () => {
    expect(discountEarlyLook({ kind: "nothing" }, 1, RUN_LOOK_MS)).toEqual({ kind: "nothing" });
    expect(discountEarlyLook({ kind: "nothing" }, 1, 60000)).toEqual({ kind: "nothing" });
  });
  it("a run that is found counts at any time, and so does every other outcome", () => {
    for (const o of [{ kind: "found-loaded", editionId: "e" }, { kind: "found-not-loaded", editionId: "e" }, { kind: "no-answer" }, { kind: "stale" }, { kind: "again", looks: 1 }] as const) {
      expect(discountEarlyLook(o, 1, 10)).toEqual(o);
    }
  });
});

describe("a run the page found on its own (the run watch), not by a press", () => {
  const found: StartCheck = { id: 5, kind: "found", phase: "loading", editionId: "e2" };
  it("holds the paid buttons and says the book has a manga, which is true for a finished edition too", () => {
    expect(holdsPaidButtons(found)).toBe(true);
    expect(startNote(found)).toEqual({ tone: "wait", text: START_FOUND });
    expect(START_FOUND).toBe("This book has a manga. This page is still loading it.");
  });
  it("ends when the page has that edition", () => {
    expect(settledBy(found, { id: "e2", status: "complete", job_id: "j" })).toBe(true);
    expect(settledBy(found, { id: "e1", status: "complete", job_id: "j" })).toBe(false);
  });
});

describe("the bar's line on a phone", () => {
  const nonec: StartCheck = { id: 1, kind: "generate", phase: "none", before: { mode: "new", newest: null } };
  it("is short, and says what the check is doing while it holds the paid buttons", () => {
    expect(startBarLine({ id: 1, kind: "generate", phase: "looking", before: { mode: "new", newest: null }, looks: 0 })).toBe(START_BAR_UNSURE);
    expect(startBarLine({ id: 1, kind: "generate", phase: "loading", editionId: "e" })).toBe(START_BAR_LOADING);
    expect(startBarLine({ id: 1, kind: "found", phase: "loading", editionId: "e" })).toBe(START_BAR_FOUND);
    expect(startBarLine(null)).toBeNull();
    for (const s of [START_BAR_UNSURE, START_BAR_LOADING, START_BAR_FOUND, START_BAR_NONE]) expect(s.length).toBeLessThanOrEqual(40);
  });
  it("also gives the result of the look (the note is behind the bar on a phone), only while it is up and no request is out", () => {
    expect(startBarLine(nonec, null, true)).toBe(START_BAR_NONE);
    expect(startBarLine(nonec)).toBeNull();
    expect(startBarLine(nonec, null, false)).toBeNull();
    expect(START_BAR_NONE).toBe("No new drawing found. You can try again.");
    expect(startBarLine(nonec, "generate", true)).toBeNull();
    expect(startBarLine({ id: 1, kind: "generate", phase: "looking", before: { mode: "new", newest: null }, looks: 0 }, "generate")).toBe(START_BAR_UNSURE);
  });
});

describe("the result line on a phone makes way for the choice", () => {
  const up = { kind: "generate", armed: true, sending: null, refusal: false, generateOff: false } as const;
  it("shows for as long as 'Press again' does", () => {
    expect(RESULT_LINE_MS).toBe(PAID_LINE_MS);
    expect(RESULT_LINE_MS).toBe(6000);
  });
  it("is up only while it is armed, and goes at once when a press goes out, when a press is refused, or when Generate is off for its own reason", () => {
    expect(barResultUp(up)).toBe(true);
    expect(barResultUp({ ...up, armed: false })).toBe(false);
    expect(barResultUp({ ...up, sending: "generate" })).toBe(false);
    expect(barResultUp({ ...up, refusal: true })).toBe(false);
    expect(barResultUp({ ...up, generateOff: true })).toBe(false);
  });
  it("over Draw the pages it is up whatever Generate's reason to be off is: that bar has no Generate and no live total", () => {
    const review = { ...up, kind: "review", generateOff: true } as const;
    expect(barResultUp(review)).toBe(true);
    expect(barResultUp({ ...review, armed: false })).toBe(false);
    expect(barResultUp({ ...review, sending: "approve" })).toBe(false);
    expect(barResultUp({ ...review, refusal: true })).toBe(false);
  });
});

describe("the note of a finished look is hidden while a paid request is out", () => {
  const nonec: StartCheck = { id: 1, kind: "retry", phase: "none", before: { mode: "same", editionId: "e1", jobId: "j1", status: "completed_with_failures" } };
  it.each(KINDS)("%s: the 'We looked twice' words show with the buttons on, and not while any request is out", (sending) => {
    expect(startNote(nonec)).toEqual({ tone: "info", text: START_NONE });
    expect(startNote(nonec, null)).toEqual({ tone: "info", text: START_NONE });
    expect(startNote(nonec, sending)).toBeNull();
  });
  it("the words of a check that holds the page stay while a request is out", () => {
    expect(startNote({ id: 1, kind: "retry", phase: "looking", before: nonec.before, looks: 0 }, "continue")?.text).toBe(START_UNSURE);
    expect(startNote({ id: 1, kind: "retry", phase: "loading", editionId: "e" }, "continue")?.text).toBe(START_LOADING);
  });
});

describe("the words", () => {
  const all = [START_LOADING, START_UNSURE, START_NONE, START_FOUND];
  it("an accepted request never says it did not start or that nothing was spent", () => {
    for (const s of [START_LOADING, START_UNSURE, START_FOUND, START_BAR_LOADING, START_BAR_UNSURE]) {
      expect(s).not.toMatch(/did not start|not start|nothing was spent|no drawing has started/i);
    }
  });
  it("only the words after two empty looks say that nothing was found, and they say it of a NEW drawing and what was done", () => {
    expect(START_NONE).toBe("We looked twice and found no new drawing. You can try again.");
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
