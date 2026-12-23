// The pure parts of the look scripts' running (scripts/look/lib.mjs): which checks may run together, how a check's output is read,
// the order of results that were measured side by side, and the line that stops a seed aimed at the wrong stack.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain .mjs module, not typed
import { SHIFT_PAGES, bookHeightVerdict, endGroup, finalOf, firstFailLine, nextStep, orderedPool, parseJobs, readResult, rerunPassLines, seedTargetProblem, selectChecks, skeletonVerdict, stateAfter, summarize, summaryLine, workerProblem } from "../../scripts/look/lib.mjs";

const check = (name: string, seed = "done", exclusive = false) => ({ name, seed, exclusive });

describe("seedTargetProblem", () => {
  it("lets the first stack seed with or without SEED_MONGODB_URL", () => {
    expect(seedTargetProblem({})).toBeNull();
    expect(seedTargetProblem({ LOOK_API: "http://localhost:8000" })).toBeNull();
    expect(seedTargetProblem({ LOOK_API: "http://localhost:8000/" })).toBeNull();
  });
  it("stops another API that has no SEED_MONGODB_URL, with one line", () => {
    const line = seedTargetProblem({ LOOK_API: "http://localhost:8010" });
    expect(line).toMatch(/SEED_MONGODB_URL/);
    expect(line).not.toMatch(/\n/);
    expect(seedTargetProblem({ LOOK_API: "http://localhost:8010", SEED_MONGODB_URL: "" })).not.toBeNull();
  });
  it("lets another API seed when it is told its database", () => {
    expect(seedTargetProblem({ LOOK_API: "http://localhost:8010", SEED_MONGODB_URL: "mongodb://127.0.0.1:27019" })).toBeNull();
    expect(seedTargetProblem({ LOOK_API: "http://localhost:8000", SEED_MONGODB_URL: "mongodb://127.0.0.1:27018" })).toBeNull();
  });
  it("stops the API of one stack with the database of the other, both ways, with one line that names both", () => {
    const first = seedTargetProblem({ SEED_MONGODB_URL: "mongodb://127.0.0.1:27019" }); // LOOK_API not set is the first stack's
    expect(first).toMatch(/http:\/\/localhost:8000/);
    expect(first).toMatch(/27019/);
    expect(first).not.toMatch(/\n/);
    expect(seedTargetProblem({ LOOK_API: "http://localhost:8000", SEED_MONGODB_URL: "mongodb://127.0.0.1:27019" })).toBe(first);
    const second = seedTargetProblem({ LOOK_API: "http://localhost:8010", SEED_MONGODB_URL: "mongodb://127.0.0.1:27018" });
    expect(second).toMatch(/http:\/\/localhost:8010/);
    expect(second).toMatch(/27018/);
  });
  it("knows a stack's database however its address is written", () => {
    for (const url of ["mongodb://localhost:27019", "mongodb://127.0.0.1:27019/", "mongodb://127.0.0.1:27019/?directConnection=true"])
      expect(seedTargetProblem({ LOOK_API: "http://localhost:8000", SEED_MONGODB_URL: url })).not.toBeNull();
  });
  it("leaves a database that is neither stack's to the seed, which has its own list", () => {
    expect(seedTargetProblem({ LOOK_API: "http://localhost:8010", SEED_MONGODB_URL: "mongodb://127.0.0.1:27028" })).toBeNull();
  });
});

describe("workerProblem (journey-check: Generate is pressed only when the replay worker would draw)", () => {
  const status = (worker: unknown) => ({ api: "ok", worker });
  it("is null only when the server says that its worker replays", () => {
    expect(workerProblem(status({ reachable: true, key_set: false, replay: true }))).toBeNull();
  });
  it("is a line for a real worker, one that is away, an answer with less in it, and no answer", () => {
    for (const said of [
      status({ reachable: true, key_set: true, replay: false }),
      status({ reachable: true, key_set: true, replay: true }), // a worker with a key is never the replay worker
      status({ reachable: false, key_set: false, replay: false }),
      status({ reachable: true, key_set: false, replay: "true" }),
      { api: "ok", reduced: true }, // what everybody but the site owner gets
      status(null),
      {},
      null,
      undefined,
      "ok",
    ]) expect(workerProblem(said), JSON.stringify(said)).toMatch(/^the replay worker does not answer/);
  });
});

describe("bookHeightVerdict (shift-check: a row's two loads must each have what the row measures)", () => {
  const load = (gap: number | null, move?: number) => ({ gap, gen: move === undefined ? null : { first: 120, move } });
  const row = { gapMax: 24, genMax: 8 };
  it("passes when both loads found a .top with little empty space under it", () => {
    const v = bookHeightVerdict([load(4), load(10)], { ...row, state: "partial", who: "owner" });
    expect(v).toMatchObject({ gap: 10, gapMissing: false, gapBad: false, genBad: false });
  });
  it("fails when EITHER load found no .top, not only when both did", () => {
    for (const loads of [[load(4), load(null)], [load(null), load(4)], [load(null), load(null)]]) {
      const v = bookHeightVerdict(loads, { ...row, state: "partial", who: "guest" });
      expect(v.gapMissing).toBe(true);
      expect(v.gapBad).toBe(true);
    }
  });
  it("lets the private book's not-found screen for a guest and a member have no .top, and not the owner's", () => {
    expect(bookHeightVerdict([load(null), load(null)], { ...row, state: "private", who: "member" }).gapBad).toBe(false);
    expect(bookHeightVerdict([load(null), load(null)], { ...row, state: "private", who: "owner" }).gapBad).toBe(true);
    // nor does a book with no page drawn exist for anybody else
    expect(bookHeightVerdict([load(null), load(null)], { ...row, state: "not-drawn", who: "guest" }).gapBad).toBe(false);
    expect(bookHeightVerdict([load(null), load(null)], { ...row, state: "not-drawn", who: "owner" }).gapBad).toBe(true);
  });
  it("fails the owner's not-drawn row when EITHER load drew no Generate manga; other rows do not need it", () => {
    for (const loads of [[load(4, 0), load(4)], [load(4), load(4, 0)], [load(4), load(4)]]) {
      const v = bookHeightVerdict(loads, { ...row, state: "not-drawn", who: "owner" });
      expect(v.genMissing).toBe(true);
      expect(v.genBad).toBe(true);
    }
    expect(bookHeightVerdict([load(4, 0), load(4, 2)], { ...row, state: "not-drawn", who: "owner" })).toMatchObject({ genMove: 2, genBad: false });
    expect(bookHeightVerdict([load(4), load(4)], { ...row, state: "not-drawn", who: "guest" }).genBad).toBe(false);
    // a member's own book that can be drawn with free pages has the button too; in the other states with free pages it is not there
    expect(bookHeightVerdict([load(4), load(4, 0)], { ...row, state: "free-ready", who: "writer" }).genBad).toBe(true);
    expect(bookHeightVerdict([load(4, 0), load(4, 0)], { ...row, state: "free-ready", who: "writer" }).genBad).toBe(false);
    expect(bookHeightVerdict([load(4), load(4)], { ...row, state: "free-out", who: "writer" }).genBad).toBe(false);
  });
  it("judges the worse of the two loads", () => {
    expect(bookHeightVerdict([load(4), load(30)], { ...row, state: "partial", who: "owner" })).toMatchObject({ gap: 30, gapBad: true });
    expect(bookHeightVerdict([load(4, 9), load(4, 0)], { ...row, state: "not-drawn", who: "owner" })).toMatchObject({ genMove: 9, genBad: true });
  });
});

describe("skeletonVerdict (a skeleton against the page it stands for)", () => {
  it("passes within the limit, either way", () => {
    expect(skeletonVerdict({ skeleton: 424, real: 400 }, 24)).toMatchObject({ ok: true, diff: 24 });
    expect(skeletonVerdict({ skeleton: 376, real: 400 }, 24)).toMatchObject({ ok: true, diff: -24 });
  });
  it("fails past the limit", () => {
    expect(skeletonVerdict({ skeleton: 425, real: 400 }, 24)).toMatchObject({ ok: false, diff: 25 });
    expect(skeletonVerdict({ skeleton: 44, real: 856 }, 24).ok).toBe(false);
  });
  it("fails when either was not found", () => {
    expect(skeletonVerdict({ skeleton: null, real: 400 }, 24)).toMatchObject({ ok: false, missing: "skeleton" });
    expect(skeletonVerdict({ skeleton: 400, real: null }, 24)).toMatchObject({ ok: false, missing: "page" });
  });
});

describe("selectChecks (run-set --only)", () => {
  const of = (name: string, script: string, optional = false) => ({ name, args: [script], optional });
  const all = [of("guard-a", "book-check.mjs"), of("shelf", "shelf-check.mjs"), of("bc-b", "book-check.mjs"), of("errors", "errors-check.mjs"), of("send", "upload-check.mjs", true)];
  const names = (only: string[] | null) => selectChecks(all, only).chosen.map((c: { name: string }) => c.name);
  it("takes every check but the optional ones when none is named", () => {
    expect(names(null)).toEqual(["guard-a", "shelf", "bc-b", "errors"]);
  });
  it("takes every check that runs book-check.mjs for `book`, in the order of the list, also mixed with other names", () => {
    expect(names(["book"])).toEqual(["guard-a", "bc-b"]);
    expect(names(["errors", "book", "send"])).toEqual(["guard-a", "bc-b", "errors", "send"]);
    expect(names(["book", "bc-b"])).toEqual(["guard-a", "bc-b"]);
  });
  it("says which name it does not know", () => {
    expect(selectChecks(all, ["book", "nope"])).toEqual({ unknown: "nope", chosen: [] });
  });
});

describe("run-set's list", () => {
  it("shows the group name `book`", () => {
    const root = resolve(__dirname, "../..");
    const names = execFileSync(process.execPath, ["scripts/look/run-set.mjs", "--only", "list"], { cwd: root, encoding: "utf8" }).trim().split("\n");
    expect(names.at(-1)).toBe("book (every check of book-check.mjs)");
  });
  it("measures layout shift on every page shift-check knows: `shift` the book page, `shift-pages` all the others", () => {
    const root = resolve(__dirname, "../..");
    const names = execFileSync(process.execPath, ["scripts/look/run-set.mjs", "--only", "list"], { cwd: root, encoding: "utf8" }).trim().split("\n");
    expect(names.slice(0, 2)).toEqual(["shift (alone)", "shift-pages (alone)"]);
    expect(SHIFT_PAGES).toEqual(["shelf", "welcome", "book", "reader", "upload", "settings", "404"]);
  });
  it("lists press, the check that presses the paid buttons against faked answers, and it is not an optional one", () => {
    const root = resolve(__dirname, "../..");
    const names = execFileSync(process.execPath, ["scripts/look/run-set.mjs", "--only", "list"], { cwd: root, encoding: "utf8" }).trim().split("\n");
    expect(names).toContain("press");
    expect(names).not.toContain("press (only when named)");
  });
  it("marks the checks that run alone, and upload is one of them (it failed beside other checks in both PR B full runs, and passed alone)", () => {
    const root = resolve(__dirname, "../..");
    const names = execFileSync(process.execPath, ["scripts/look/run-set.mjs", "--only", "list"], { cwd: root, encoding: "utf8" }).trim().split("\n");
    expect(names).toContain("upload (alone)");
    expect(names).toContain("slide-choose (alone)");
    expect(names).toContain("guard-before (alone)");
    expect(names).toContain("upload-send (alone) (only when named)");
    // the reading checks still run beside others
    for (const n of ["shots", "reader", "account", "settings", "shelf", "press"]) expect(names).toContain(n);
  });
});

describe("parseJobs", () => {
  it("takes 1 to 8 and says what is wrong otherwise", () => {
    expect(parseJobs(null, 4)).toBe(4);
    expect(parseJobs("1", 4)).toBe(1);
    expect(parseJobs("8", 4)).toBe(8);
    for (const bad of ["0", "9", "-1", "2.5", "x", ""]) expect(typeof parseJobs(bad, 4)).toBe("string");
  });
});

describe("orderedPool", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it("keeps the order of the items whatever finishes first", async () => {
    const seen: number[] = [];
    const out = await orderedPool([30, 5, 20, 1, 10], 3, async (ms: number, i: number) => {
      await wait(ms);
      return `${i}:${ms}`;
    }, (_v: string, i: number) => seen.push(i));
    expect(out).toEqual(["0:30", "1:5", "2:20", "3:1", "4:10"]);
    expect(seen).toEqual([0, 1, 2, 3, 4]); // each reported only after all before it
  });
  it("never runs more than the limit at once, and does use it", async () => {
    let now = 0;
    let most = 0;
    await orderedPool(Array.from({ length: 12 }, (_, i) => i), 4, async () => {
      now++;
      most = Math.max(most, now);
      await wait(5);
      now--;
    });
    expect(most).toBe(4);
  });
  it("with a limit of 1 runs one after the other, in order", async () => {
    const started: number[] = [];
    await orderedPool([3, 2, 1], 1, async (x: number) => {
      started.push(x);
      await wait(x);
    });
    expect(started).toEqual([3, 2, 1]);
  });
  it("starts nothing new after a failure, and throws the first error", async () => {
    const started: number[] = [];
    await expect(
      orderedPool([0, 1, 2, 3, 4, 5], 2, async (x: number) => {
        started.push(x);
        await wait(3);
        if (x === 1) throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(started.length).toBeLessThan(6);
  });
  it("handles no items", async () => {
    expect(await orderedPool([], 4, async () => 1)).toEqual([]);
  });
});

describe("readResult", () => {
  it("reads book-check's lines and verdict (ok / FAIL lines)", () => {
    const text = "ok   one\nok   two\ninfo route probes: 14\nALL CHECKS PASSED\nscreenshots: /x/\n";
    expect(readResult(text, 0)).toEqual({ result: "PASS", passed: 2, failed: 0, why: "" });
    const bad = "ok   one\nFAIL two\nSOME CHECKS FAILED\n";
    expect(readResult(bad, 1)).toMatchObject({ result: "FAIL", passed: 1, failed: 1 });
  });
  it("reads shots' count line", () => {
    expect(readResult("PASS a\nPASS b\n223 PASS, 0 FAIL\n", 0)).toMatchObject({ result: "PASS", passed: 223, failed: 0 });
    expect(readResult("PASS a\nFAIL b\n1 PASS, 1 FAIL\n", 1)).toMatchObject({ result: "FAIL", passed: 1, failed: 1 });
  });
  it("reads the PASSED / FAILED line of upload, account, visitor and settings", () => {
    expect(readResult("writes attempted: 8\nPASSED: 839 ok, 0 FAIL. Screenshots: /x/\n", 0)).toMatchObject({ result: "PASS", passed: 839, failed: 0 });
    expect(readResult("\nFAILED: 40 ok, 2 failed. Screenshots: /x/\n", 1)).toMatchObject({ result: "FAIL", passed: 40, failed: 2 });
  });
  it("reads reader's and errors' count line", () => {
    expect(readResult("585 ok, 0 FAIL, 38 info; screenshots in /x/\n", 0)).toMatchObject({ result: "PASS", passed: 585, failed: 0 });
    expect(readResult("\n12 ok, 3 FAIL, 6 non-GET requests attempted. Screenshots: /x/\n", 1)).toMatchObject({ result: "FAIL", passed: 12, failed: 3 });
  });
  it("reads shift-check's rows line (R rows, F failed)", () => {
    expect(readResult("writes attempted: 0 (all aborted)\n86 rows, 0 failed (17 min)\n", 0)).toMatchObject({ result: "PASS", passed: 86, failed: 0 });
    expect(readResult("FAIL book:finished guest 390 0ms 0.2\n86 rows, 2 failed (17 min)\n", 1)).toMatchObject({ result: "FAIL", passed: 84, failed: 2 });
  });
  it("is a FAIL when no result line was printed", () => {
    expect(readResult("ok   one\nok   two\n", 0)).toMatchObject({ result: "FAIL", why: "no result line" });
    expect(readResult("", null)).toMatchObject({ result: "FAIL", why: "no result line" });
    expect(readResult("shift-check: the seed (complete) failed: boom\n", 1)).toMatchObject({ result: "FAIL" });
  });
  it("is a FAIL when it ran zero checks", () => {
    expect(readResult("ALL CHECKS PASSED\n", 0)).toMatchObject({ result: "FAIL", why: "no checks ran" });
    expect(readResult("0 PASS, 0 FAIL\n", 0)).toMatchObject({ result: "FAIL", why: "no checks ran" });
    expect(readResult("PASSED: 0 ok, 0 FAIL. Screenshots: /x/\n", 0)).toMatchObject({ result: "FAIL", why: "no checks ran" });
  });
  it("is a FAIL when the verdict says pass but a FAIL line or a non-zero exit says otherwise", () => {
    expect(readResult("ok   a\nFAIL b\nALL CHECKS PASSED\n", 0)).toMatchObject({ result: "FAIL" });
    expect(readResult("ok   a\nALL CHECKS PASSED\n", 137)).toMatchObject({ result: "FAIL", why: "exit code 137" });
    expect(readResult("ok   a\nALL CHECKS PASSED\n", null)).toMatchObject({ result: "PASS" }); // exit code unknown (not asked)
  });
  it("uses the last result line, and ignores text that only looks like one", () => {
    expect(readResult("ALL CHECKS PASSED\nok   a\nSOME CHECKS FAILED\n", 1).result).toBe("FAIL");
    expect(readResult("ok   the words ALL CHECKS PASSED are in a message\n", 0).result).toBe("FAIL");
  });
});

describe("nextStep", () => {
  const read = (n: string) => check(n);
  const alone = (n: string) => check(n, "own", true);
  it("starts read-only checks of the same seed up to the number of jobs", () => {
    const pending = ["a", "b", "c", "d", "e"].map(read);
    expect(nextStep({ pending, running: [], seedNow: "done", jobs: 3 })).toEqual({ action: "start", checks: pending.slice(0, 3) });
    expect(nextStep({ pending: pending.slice(3), running: pending.slice(0, 3), seedNow: "done", jobs: 3 })).toEqual({ action: "wait" });
    expect(nextStep({ pending: pending.slice(3), running: pending.slice(0, 2), seedNow: "done", jobs: 3 })).toEqual({ action: "start", checks: [pending[3]] });
  });
  it("with one job runs one at a time", () => {
    const pending = [read("a"), read("b")];
    expect(nextStep({ pending, running: [], seedNow: "done", jobs: 1 })).toEqual({ action: "start", checks: [pending[0]] });
    expect(nextStep({ pending: [pending[1]], running: [pending[0]], seedNow: "done", jobs: 1 })).toEqual({ action: "wait" });
  });
  it("runs a check that must be alone only when nothing runs, and nothing starts beside it", () => {
    const pending = [alone("guard"), read("a")];
    expect(nextStep({ pending, running: [read("x")], seedNow: "done", jobs: 3 })).toEqual({ action: "wait" });
    expect(nextStep({ pending, running: [], seedNow: "done", jobs: 3 })).toEqual({ action: "start", checks: [pending[0]] });
    expect(nextStep({ pending: [pending[1]], running: [pending[0]], seedNow: null, jobs: 3 })).toEqual({ action: "wait" });
  });
  it("does not let read-only checks behind a lone check jump ahead of it", () => {
    const pending = [read("a"), alone("g"), read("b")];
    expect(nextStep({ pending, running: [], seedNow: "done", jobs: 4 })).toEqual({ action: "start", checks: [pending[0]] });
    expect(nextStep({ pending: pending.slice(1), running: [pending[0]], seedNow: "done", jobs: 4 })).toEqual({ action: "wait" });
  });
  it("seeds the state a check needs only when nothing runs", () => {
    const visitor = check("visitor", "visitor");
    expect(nextStep({ pending: [visitor], running: [], seedNow: "done", jobs: 3 })).toEqual({ action: "seed", seed: "visitor" });
    expect(nextStep({ pending: [visitor], running: [read("a")], seedNow: "done", jobs: 3 })).toEqual({ action: "wait" });
    expect(nextStep({ pending: [read("a")], running: [], seedNow: null, jobs: 3 })).toEqual({ action: "seed", seed: "done" });
  });
  it("does not start a read-only check of one seed beside one of another", () => {
    const pending = [read("a"), check("v", "visitor"), read("b")];
    expect(nextStep({ pending, running: [], seedNow: "done", jobs: 4 })).toEqual({ action: "start", checks: [pending[0]] });
  });
  it("seeds for a lone check that needs a seed, and not for one that seeds itself", () => {
    expect(nextStep({ pending: [check("send", "done", true)], running: [], seedNow: null, jobs: 3 })).toEqual({ action: "seed", seed: "done" });
    expect(nextStep({ pending: [alone("g")], running: [], seedNow: null, jobs: 3 })).toEqual({ action: "start", checks: [alone("g")] });
  });
  it("starts a check that needs no seed (seed none) in any state, beside the others, and seeds nothing for it", () => {
    const none = check("press", "none");
    expect(nextStep({ pending: [none], running: [], seedNow: null, jobs: 3 })).toEqual({ action: "start", checks: [none] });
    expect(nextStep({ pending: [none], running: [], seedNow: "visitor", jobs: 3 })).toEqual({ action: "start", checks: [none] });
    expect(nextStep({ pending: [none], running: [read("a")], seedNow: "done", jobs: 3 })).toEqual({ action: "start", checks: [none] });
    expect(nextStep({ pending: [read("a"), none], running: [], seedNow: "done", jobs: 3 })).toEqual({ action: "start", checks: [read("a"), none] });
    // it does not hold up a lone check behind it, and a lone check does not run beside it
    expect(nextStep({ pending: [alone("g")], running: [none], seedNow: null, jobs: 3 })).toEqual({ action: "wait" });
  });
  it("is done when nothing is left, and waits while something runs", () => {
    expect(nextStep({ pending: [], running: [], seedNow: "done", jobs: 3 })).toEqual({ action: "done" });
    expect(nextStep({ pending: [], running: [read("a")], seedNow: "done", jobs: 3 })).toEqual({ action: "wait" });
  });
});

describe("summary", () => {
  const entry = (name: string, result: string, passed: number, failed: number, seconds: number, extra = {}) => ({ name, result, passed, failed, seconds, why: "", ...extra });
  it("prints name, result, passed, failed and seconds", () => {
    const line = summaryLine(entry("shots", "PASS", 223, 0, 41.6));
    expect(line).toMatch(/^shots\s+PASS\s+223 passed\s+0 failed 42 s$/);
  });
  it("says both results of a check that was run again, and lists the reruns", () => {
    const flaky = entry("reader", "FAIL", 100, 1, 90, { why: "1 FAIL line(s)", again: entry("reader", "PASS", 101, 0, 80) });
    expect(summaryLine(flaky)).toMatch(/FAIL.*run again alone: PASS 101 passed 0 failed 80 s/);
    const s = summarize([entry("shots", "PASS", 5, 0, 1), flaky]);
    expect(s.pass).toBe(true); // it counts as a FAIL only when it fails alone too
    expect(s.lines.at(-1)).toMatch(/run again alone \(1\): reader \(FAIL with others, PASS alone\)/);
    expect(finalOf(flaky).result).toBe("PASS");
  });
  it("fails when a check fails alone as well, or when there is no check", () => {
    const hard = entry("reader", "FAIL", 1, 1, 9, { why: "x", again: entry("reader", "FAIL", 1, 1, 9, { why: "x" }) });
    expect(summarize([entry("shots", "PASS", 5, 0, 1), hard]).pass).toBe(false);
    expect(summarize([entry("shots", "FAIL", 5, 1, 1, { why: "x" })]).pass).toBe(false);
    expect(summarize([]).pass).toBe(false);
  });
});

describe("a console error printed on its own lines", () => {
  it("counts as one FAIL, and its indented lines are not read as results", () => {
    const text = "ok   one\nFAIL 390-light: no console errors\n    1) A tree hydrated but some attributes\n       FAIL ok PASS inside the text\nSOME CHECKS FAILED\n";
    expect(readResult(text, 1)).toMatchObject({ result: "FAIL", passed: 1, failed: 1 });
    expect(firstFailLine(text, "x")).toBe("FAIL 390-light: no console errors");
  });
});

describe("firstFailLine", () => {
  it("takes the first FAIL line of a check's output, cut at 300 characters", () => {
    expect(firstFailLine("ok   a\nFAIL b: the title is wrong\nFAIL c\nSOME CHECKS FAILED\n", "x")).toBe("FAIL b: the title is wrong");
    expect(firstFailLine(`FAIL ${"y".repeat(500)}`, "x")).toHaveLength(300);
  });
  it("falls back to the first line that names an error, then to the reason", () => {
    expect(firstFailLine("ok a\nbrowserContext.newPage: Target page, context or browser has been closed\n", "no result line")).toMatch(/^browserContext\.newPage/);
    expect(firstFailLine("Error: boom\n   at x", "no result line")).toBe("Error: boom");
    expect(firstFailLine("nothing useful\n", "no result line")).toBe("no result line");
  });
});

describe("rerunPassLines", () => {
  const entry = (name: string, result: string, extra = {}) => ({ name, result, passed: 1, failed: result === "PASS" ? 0 : 1, seconds: 1, why: "", ...extra });
  it("says none when no check needed its lone rerun", () => {
    expect(rerunPassLines([entry("shots", "PASS"), entry("reader", "PASS")])).toEqual(["rerun-passes: none"]);
    expect(rerunPassLines([])).toEqual(["rerun-passes: none"]);
  });
  it("names each check that failed beside others and passed alone, with its first FAIL line underneath", () => {
    const flaky = entry("shots", "FAIL", { firstFail: "FAIL 390-light: console error: hydration", again: entry("shots", "PASS") });
    const flaky2 = entry("errors", "FAIL", { why: "no result line", again: entry("errors", "PASS") });
    const lines = rerunPassLines([entry("shift", "PASS"), flaky, flaky2]);
    expect(lines).toEqual(["rerun-passes: shots, errors", "  shots: FAIL 390-light: console error: hydration", "  errors: no result line"]);
  });
  it("leaves out a check that failed alone as well (that one is a plain FAIL)", () => {
    const hard = entry("reader", "FAIL", { why: "x", again: entry("reader", "FAIL", { why: "x" }) });
    expect(rerunPassLines([hard])).toEqual(["rerun-passes: none"]);
  });
  it("cuts a long first FAIL line at 300 characters", () => {
    const flaky = entry("shots", "FAIL", { firstFail: "z".repeat(900), again: entry("shots", "PASS") });
    expect(rerunPassLines([flaky])[1]).toBe(`  shots: ${"z".repeat(300)}`);
  });
  it("is part of the summary, apart from its lines, and does not change the verdict", () => {
    const flaky = entry("shots", "FAIL", { firstFail: "FAIL a", again: entry("shots", "PASS") });
    const s = summarize([entry("reader", "PASS"), flaky]);
    expect(s.pass).toBe(true);
    expect(s.rerunPasses).toEqual(["rerun-passes: shots", "  shots: FAIL a"]);
    expect(summarize([entry("reader", "PASS")]).rerunPasses).toEqual(["rerun-passes: none"]);
  });
});

describe("stateAfter", () => {
  it("a check that leaves a state, and passed, leaves it", () => {
    expect(stateAfter({ name: "shift", leaves: "done" }, "PASS", null)).toBe("done");
  });
  it("a check that leaves a state but failed or was killed leaves the state unknown, so the next check and the end reseed", () => {
    expect(stateAfter({ name: "shift", leaves: "done" }, "FAIL", "done")).toBeNull();
    expect(stateAfter({ name: "shift", leaves: "done" }, "FAIL", null)).toBeNull();
  });
  it("a check that leaves nothing in particular keeps the state as it was", () => {
    expect(stateAfter({ name: "shots" }, "PASS", "done")).toBe("done");
    expect(stateAfter({ name: "shots" }, "FAIL", "done")).toBe("done");
    expect(stateAfter({ name: "shots" }, "PASS", null)).toBeNull();
  });
});

describe("endGroup", { timeout: 30_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "look-endgroup-"));
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn: () => boolean) => {
    for (let i = 0; i < 100 && !fn(); i++) await wait(50);
  };
  it("asks first, so the child can end what it started, and does not kill when it answers", async () => {
    const mark = join(root, "asked");
    const child = spawn("sh", ["-c", `trap 'echo asked > "${mark}"; exit 0' TERM; while :; do sleep 0.1; done`], { detached: true, stdio: "ignore" });
    await until(() => child.pid !== undefined);
    await wait(300); // the trap is set
    const started = Date.now();
    await endGroup(child, 5000);
    expect(existsSync(mark)).toBe(true);
    expect(readFileSync(mark, "utf8")).toBe("asked\n");
    expect(Date.now() - started).toBeLessThan(4000);
    expect(alive(child.pid as number)).toBe(false);
  });
  it("kills the whole group after the grace when the child ignores the request", async () => {
    const pids = join(root, "pids");
    const child = spawn("sh", ["-c", `trap '' TERM; sleep 60 & echo $! > "${pids}"; wait`], { detached: true, stdio: "ignore" });
    await until(() => existsSync(pids));
    await wait(200);
    const sleeper = Number(readFileSync(pids, "utf8").trim());
    expect(alive(sleeper)).toBe(true);
    await endGroup(child, 400);
    await until(() => !alive(sleeper));
    expect(alive(sleeper)).toBe(false);
    expect(alive(child.pid as number)).toBe(false);
  });
  it("does nothing to a child that has already ended", async () => {
    const child = spawn("sh", ["-c", "exit 0"], { detached: true, stdio: "ignore" });
    await new Promise((r) => child.once("close", r));
    await endGroup(child, 100);
  });
  it("tidies up", () => {
    rmSync(root, { recursive: true, force: true });
  });
});
