// The pure parts of the look scripts' running (scripts/look/lib.mjs): which checks may run together, how a check's output is read,
// the order of results that were measured side by side, and the line that stops a seed aimed at the wrong stack.
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain .mjs module, not typed
import { finalOf, nextStep, orderedPool, parseJobs, readResult, seedTargetProblem, summarize, summaryLine } from "../../scripts/look/lib.mjs";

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
