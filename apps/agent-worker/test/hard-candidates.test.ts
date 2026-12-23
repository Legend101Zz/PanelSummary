/**
 * The guard in front of the goals' tools: a candidate that would keep the drawing code or the name check busy for
 * minutes is refused before they see it, and everything else goes through as it came. Fake fetch only.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { runGoal, type GoalTool } from "@panelsummary/agent-runtime";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PAGES, PLAN, UNDERSTANDING } from "../../../packages/manga-render/test/fixtures/happy-prince.js";
import { CANDIDATE_ARG } from "../src/goals/common.js";
import { GOALS } from "../src/goals/index.js";
import { TERSE_REPAIR } from "../src/goals/manga-page.js";
import { guarded, hardCandidateIssues, LONGEST_TEXT, LONGEST_WORD } from "../src/hard-candidates.js";
import { executeDefinition } from "../src/run-goal.js";
import { loadSkill } from "../src/skills/load.js";

const line = (text: unknown, kind = "narration") => ({ kind, text, fidelity: "paraphrase" });
const page = (...panels: unknown[][]) => ({ schema: "manga-page.v1", panels: panels.map((text, i) => ({ id: `p${i + 1}`, text })) });
const cast = (...names: unknown[]) => ({ schema: "book-understanding.v1", cast: names.map((name, i) => ({ id: `c${i + 1}`, name })) });
const codes = (candidate: unknown) => hardCandidateIssues(candidate).map((issue) => issue.code);
/** `count` letters in words of 9 letters. */
const letters = (count: number) => "beautiful ".repeat(Math.ceil(count / 10)).slice(0, count).replace(/ $/, "a");

const TOOLS = ["preview_page", "submit_page", "submit_plan", "submit_understanding", "revise_understanding"];
/** Tools that note what reaches them. */
function tools(seen: unknown[]): GoalTool[] {
  return TOOLS.map((name) => ({
    name,
    description: `the ${name}`,
    parameters: Type.Object({ [CANDIDATE_ARG]: Type.String() }),
    execute: async (args) => (seen.push(args), { text: "ACCEPTED", accepted: {} }),
  }));
}

describe("the limits", () => {
  it("a word of up to 60 letters passes, a longer one does not", () => {
    expect(codes(page([line("a".repeat(LONGEST_WORD))]))).toEqual([]);
    expect(codes(page([], [line(`He said ${"a".repeat(LONGEST_WORD + 1)} twice`)]))).toEqual(["WORD_TOO_LONG"]);
  });

  it("counts a word as it is drawn: a sign of a PDF that stands for three letters is three", () => {
    expect(codes(page([line("\uFB03".repeat(20))]))).toEqual([]);
    expect(codes(page([line("\uFB03".repeat(21))]))).toEqual(["WORD_TOO_LONG"]);
  });

  it("a text of up to 300 letters passes, a longer one does not, whatever its kind", () => {
    for (const kind of ["speech", "narration", "caption", "sfx"]) {
      expect(codes(page([line(letters(LONGEST_TEXT), kind)]))).toEqual([]);
      expect(codes(page([line(letters(LONGEST_TEXT + 1), kind)]))).toEqual(["TEXT_TOO_LONG"]);
    }
  });

  const some = (count: number, text = "Oh") => Array.from({ length: count }, () => line(text));

  it("a panel holds 500 letters and 8 texts", () => {
    expect(codes(page(some(2, letters(250))))).toEqual([]);
    expect(codes(page([line(letters(250)), line(letters(251))]))).toEqual(["PANEL_TOO_FULL"]);
    expect(codes(page(some(8)))).toEqual([]);
    expect(codes(page([], some(9)))).toEqual(["PANEL_TOO_FULL"]);
  });

  it("a page holds 1,100 letters and 26 texts", () => {
    expect(codes(page(...Array.from({ length: 4 }, () => [line(letters(275))])))).toEqual([]);
    expect(codes(page(...Array.from({ length: 4 }, () => [line(letters(275))]), [line("a")]))).toEqual(["PAGE_TOO_FULL"]);
    expect(codes(page(some(8), some(8), some(8), some(2)))).toEqual([]);
    expect(codes(page(some(8), some(8), some(8), some(3)))).toEqual(["PAGE_TOO_FULL"]);
  });

  it("what is not drawn has no limit: a beat, a purpose, the notes of the claim map", () => {
    const long = "a".repeat(5000);
    expect(codes({ ...page([line("Oh")]), purpose: long, claim_map: [{ claim: "c1", how: long }], panels: [{ id: "p1", beat: long, text: [line("Oh")] }] })).toEqual([]);
  });

  it("a name with a sign that can grow a pattern does not pass, a name with brackets does", () => {
    for (const name of ["(a|aa)+$", "a+", "a*", "What?", "a{9}", "a|b", ["a+"]]) expect(codes(cast("The Swallow", name))).toEqual(["NAME_SIGNS"]);
    expect(codes(cast("Taffy (Taffimai Metallumai)", "The poor Prince (the swineherd)", "Mr. O'Hara-Jones, Jr.", "St. John [the elder]", undefined, 7))).toEqual([]);
  });

  it("does not stumble over a candidate of a wrong form: the tool answers that", () => {
    for (const odd of [null, 7, "x", [], {}, { panels: {} }, { panels: [null, 3, { text: "x" }, { text: [null, 3, {}, line(7)] }] }, { cast: "x" }, { cast: [null, "a+", {}] }]) {
      expect(hardCandidateIssues(odd)).toEqual([]);
    }
  });
});

describe("the refusal", () => {
  const seen: unknown[] = [];
  const tool = (name: string) => guarded(tools(seen)).find((one) => one.name === name)!;
  const hard = JSON.stringify(page([line("a".repeat(LONGEST_WORD + 1))]));
  beforeEach(() => void (seen.length = 0));

  it("is in the words of the tools, says where and what, and the tool never sees the candidate", async () => {
    const submit = await tool("submit_page").execute({ [CANDIDATE_ARG]: hard }, undefined);
    expect(submit.accepted).toBeUndefined();
    expect(submit.text).toMatch(/^REJECTED: 1 error\(s\) must be fixed before this can be accepted\.\n\n1\. \[ERROR WORD_TOO_LONG\] panel p1 text 0: the word "a{40}\.\.\." has 61 letters; the limit is 60\./);
    expect(submit.text).toContain("call the submit tool again with the complete corrected JSON");
    expect(submit.text).toContain(TERSE_REPAIR);
    expect(submit.note).toBe("errors=1 WORD_TOO_LONG");
    const preview = await tool("preview_page").execute({ [CANDIDATE_ARG]: hard }, undefined);
    expect(preview.text).toMatch(/^1 error\(s\) would block submission:/);
    expect(preview.text).toContain("call preview_page again");
    expect(seen).toEqual([]);
  });

  it("asks for the patch again when a patch was refused, and for the whole answer when that was", async () => {
    const hardCast = { [CANDIDATE_ARG]: JSON.stringify(cast("a+")) };
    const patch = await tool("revise_understanding").execute(hardCast, undefined);
    expect(patch.text).toContain("Nothing of this patch was taken");
    expect(patch.text).toContain("call revise_understanding again");
    const whole = await tool("submit_understanding").execute(hardCast, undefined);
    expect(whole.text).toContain("call the submit tool again with the complete corrected JSON");
    expect(whole.text).not.toContain(TERSE_REPAIR);
    expect(seen).toEqual([]);
  });

  it("sees through escapes, a code fence and an answer that is the object itself", async () => {
    const escaped = `{"panels":[{"id":"p1","text":[{"kind":"narration","text":"${"\\u0061".repeat(LONGEST_WORD + 1)}"}]}]}`;
    for (const args of [escaped, `\`\`\`json\n${hard}\n\`\`\``, JSON.parse(hard)]) {
      expect((await tool("submit_page").execute({ [CANDIDATE_ARG]: args }, undefined)).note).toBe("errors=1 WORD_TOO_LONG");
    }
    expect(seen).toEqual([]);
  });

  it("stays short, however much is wrong", async () => {
    const all = page(...Array.from({ length: 300 }, () => Array.from({ length: 9 }, () => line("a".repeat(400)))));
    expect((await tool("submit_page").execute({ [CANDIDATE_ARG]: all }, undefined)).text.length).toBeLessThan(10_000);
  });

  it("everything else reaches the tool as it came, also what is no JSON", async () => {
    const signal = new AbortController().signal;
    const execute = vi.fn(async () => ({ text: "from the tool" }));
    const [one] = guarded([{ ...tools([])[1], execute }]);
    for (const args of [{ [CANDIDATE_ARG]: JSON.stringify(page([line("Oh")])) }, { [CANDIDATE_ARG]: "not json" }, {}]) {
      expect(await one.execute(args, signal)).toEqual({ text: "from the tool" });
      expect(execute).toHaveBeenLastCalledWith(args, signal);
      expect(execute.mock.lastCall![0 as never]).toBe(args);
    }
  });
});

/** Every page, understanding and plan in the saved answers of real runs that the repo keeps. */
function savedAnswers(): { pages: unknown[]; understandings: unknown[]; plans: unknown[] } {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const found = { pages: [...PAGES] as unknown[], understandings: [UNDERSTANDING] as unknown[], plans: [PLAN] as unknown[] };
  const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const some = (value: unknown, fits: (one: Record<string, unknown>) => unknown) => Array.isArray(value) && value.some((one) => isRecord(one) && fits(one));
  const walk = (value: unknown): void => {
    if (isRecord(value)) {
      if (some(value.panels, (panel) => Array.isArray(panel.text))) found.pages.push(value);
      if (some(value.cast, (member) => member.look)) found.understandings.push(value);
      if (some(value.pages, (one) => one.beat && !one.panels)) found.plans.push(value);
    }
    if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  const read = (path: string): void => {
    if (statSync(path).isDirectory()) return readdirSync(path).forEach((name) => read(`${path}/${name}`));
    if (/\.json(\.gz)?$/.test(path)) walk(JSON.parse((path.endsWith(".gz") ? gunzipSync(readFileSync(path)) : readFileSync(path)).toString()));
  };
  for (const place of ["packages/manga-render/test/fixtures", "scripts/fixtures/replays", "backend/samples", "apps/agent-worker/test/fixtures"]) read(root + place);
  return found;
}

it("lets every saved answer of a real run through", () => {
  const { pages, understandings, plans } = savedAnswers();
  expect(pages.length).toBeGreaterThan(190);
  expect(understandings.length).toBeGreaterThan(80);
  expect(plans.length).toBeGreaterThan(2);
  expect([...pages, ...understandings, ...plans].flatMap(hardCandidateIssues)).toEqual([]);
});

describe("in a run", () => {
  type Reply = { text: string } | { tool: string; input: unknown };
  let replies: Reply[];
  let bodies: string[];
  let savedKey: string | undefined;

  function answer(reply: Reply): Response {
    const block = "text" in reply ? { type: "text", text: "" } : { type: "tool_use", id: `t${bodies.length}`, name: reply.tool, input: {} };
    const delta = "text" in reply ? { type: "text_delta", text: reply.text } : { type: "input_json_delta", partial_json: JSON.stringify(reply.input) };
    const events = [
      { type: "message_start", message: { id: `m${bodies.length}`, type: "message", role: "assistant", model: "x", content: [], usage: { input_tokens: 10, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: block },
      { type: "content_block_delta", index: 0, delta },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "text" in reply ? "end_turn" : "tool_use" }, usage: { output_tokens: 20 } },
      { type: "message_stop" },
    ];
    return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  }

  beforeEach(() => {
    savedKey = process.env.MINIMAX_API_KEY;
    process.env.MINIMAX_API_KEY = "fake-key-for-tests";
    replies = [];
    bodies = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        bodies.push(String(init?.body));
        return answer(replies[Math.min(bodies.length, replies.length) - 1]);
      }),
    );
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.MINIMAX_API_KEY;
    else process.env.MINIMAX_API_KEY = savedKey;
    vi.unstubAllGlobals();
  });

  const limits = { maxTurns: 6, maxToolCalls: 6, maxSubmits: 3, maxOutputTokens: 4000, maxCostUsd: 1, timeoutMs: 60_000 };
  const goal = (seen: unknown[]) => ({
    defaults: { model: "MiniMax-M3", thinking: "off", limits },
    parseInput: (x: unknown) => x,
    prepare: () => ({ skillName: "manga-page", userPrompt: "go", tools: tools(seen), submitTool: "submit_page", limits, allowImages: false, finalize: (x: unknown) => x }),
  });
  const run = (seen: unknown[]) => executeDefinition(goal(seen) as never, { goal_type: "MANGA_PAGE", run_id: "r1", input: {} } as never);
  const hard = JSON.stringify(page([line("a".repeat(LONGEST_WORD + 1))]));
  const good = JSON.stringify(page([line("Oh")]));

  it("preview and submit refuse a hard candidate, and the model can repair it", async () => {
    replies = [{ tool: "preview_page", input: { [CANDIDATE_ARG]: hard } }, { tool: "submit_page", input: { [CANDIDATE_ARG]: hard } }, { tool: "submit_page", input: { [CANDIDATE_ARG]: good } }, { text: "done" }];
    const seen: unknown[] = [];
    const outcome = await run(seen);
    expect(outcome.state).toBe("SUCCEEDED");
    expect(seen).toEqual([{ [CANDIDATE_ARG]: good }]);
    expect(bodies[1]).toContain("1 error(s) would block submission:");
    expect(bodies[2]).toContain("REJECTED: 1 error(s) must be fixed");
  }, 60_000);

  it("an answer in plain text meets the guard too", async () => {
    replies = [{ text: hard }];
    const seen: unknown[] = [];
    const outcome = await run(seen);
    expect(outcome.state).toBe("FAILED");
    expect(outcome.trace?.text_fallback_used).toBe(true);
    expect(seen).toEqual([]);
  }, 60_000);

  it("sends the provider the same bytes as a run without the guard", async () => {
    replies = [{ text: "no" }];
    const unit = { id: "s1u1", page_start: 1, page_end: 1, text: "The Swallow flew over the city to see the Happy Prince." };
    const inputs = {
      MANGA_PAGE: { book: { title: "T", author: "A" }, understanding: UNDERSTANDING, plan: PLAN, page_number: 3, units: [unit] },
      BOOK_UNDERSTANDING: { book: { title: "T", author: "A", sections: [{ id: "s1", title: "One", unit_ids: ["s1u1"] }], units: [{ ...unit, section_id: "s1" }] } },
    };
    for (const [type, input] of Object.entries(inputs)) {
      const definition = GOALS[type as "MANGA_PAGE"];
      bodies = [];
      const outcome = await executeDefinition(definition, { goal_type: type as "MANGA_PAGE", run_id: "r1", input });
      expect(outcome.trace?.stop_reason, JSON.stringify(outcome).slice(0, 300)).toBeDefined();
      const guardedBodies = bodies;
      bodies = [];
      const { model, thinking } = definition.defaults;
      const prepared = definition.prepare(definition.parseInput(input), { model, thinking, vision: false });
      await runGoal({
        ...prepared,
        goalType: type,
        runId: "r1",
        model,
        thinking,
        skill: await loadSkill(prepared.skillName),
        textFallbackArgument: CANDIDATE_ARG,
      }).catch(() => undefined);
      expect(bodies.length).toBeGreaterThan(0);
      expect(guardedBodies).toEqual(bodies);
      expect(JSON.parse(bodies[0]).tools.length).toBeGreaterThan(0);
    }
  }, 120_000);
});
