import { readFileSync } from "node:fs";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GoalRunError, relayAddress, relayProblem, runGoal, THINKING_LEVELS, type GoalRunRequest, type GoalTrace } from "../src/index.js";
import { MAX_LETTERS } from "../src/relay.js";
import { answerOf, frame, goal, OUR_KEY, plainError, relayError, submits, submitTool, ticketFor, twoServers, type Answer, type Got, type Reply } from "./two-servers.js";

let two: Awaited<ReturnType<typeof twoServers>>;
beforeEach(async () => void (two = await twoServers()));
afterEach(async () => {
  vi.useRealTimers();
  expect(two.refused).toEqual([]);
  await two.end();
});

const TICKET = ticketFor(1);
const relayed = (overrides: Partial<GoalRunRequest> = {}) => goal({ relay: { pair: "minimax-flash", ticket: TICKET }, ...overrides });
const failed = (run: GoalRunRequest) =>
  runGoal(run).then(
    () => expect.fail("the run did not fail"),
    (error: Error & { trace?: GoalTrace }) => error,
  );
/** The library waits 2 and 4 seconds before it tries again. */
const withoutWaits = () => {
  const real = globalThis.setTimeout;
  vi.stubGlobal("setTimeout", Object.assign((run: () => void, ms?: number, ...rest: []) => real(run, ms === 2000 || ms === 4000 ? 1 : ms, ...rest), real));
};
/** On our key the library sometimes begins one more call after the accepted answer, before the goal stops it: without that one. */
const toAcceptance = (all: Got[]) => all.filter((got) => !JSON.stringify(got.body.messages).includes("ACCEPTED"));
const nothingSent = () => expect([two.minimax.length, two.relay.length]).toEqual([0, 0]);

describe("a run on a person's own key never uses ours", () => {
  it.each([
    ["no ticket", { pair: "minimax-flash" }],
    ["an empty ticket", { pair: "minimax-flash", ticket: "" }],
    ["our key as the ticket", { pair: "minimax-flash", ticket: OUR_KEY }],
    ["a ticket that would break the header", { pair: "minimax-flash", ticket: "relay-v1|a\r\nx: y" }],
    ["an endless ticket", { pair: "minimax-flash", ticket: `relay-v1|${"a".repeat(5000)}` }],
    ["no pair", { ticket: TICKET }],
    ["an unknown pair", { pair: "other", ticket: TICKET }],
    ["a pair that is a word of the language", { pair: "constructor", ticket: TICKET }],
    ["an address of its own", { pair: "minimax-flash", ticket: TICKET, url: "http://127.0.0.1:9" }],
    ["null", null],
    ["false", false],
    ["an empty text", ""],
    ["a list", []],
  ])("sends nothing anywhere with %s", async (_name, relay) => {
    const error = await failed(goal({ relay: relay as never }));
    expect(error.message).not.toContain("relay-v1");
    expect(error.message).not.toContain(OUR_KEY);
    nothingSent();
  });

  it("sends nothing with a model that is not the pair's", async () => {
    await failed(relayed({ model: "MiniMax-M3" }));
    nothingSent();
  });

  it.each([undefined, "", "not an address", "https://api.minimax.io/anthropic", "http://api.example.org", "https://127.0.0.1:8000", "http://127.0.0.1.example.org", "file:///tmp/x"])(
    "sends nothing with RELAY_URL %s",
    async (address) => {
      vi.stubEnv("RELAY_URL", address);
      expect(relayAddress()).toBeUndefined();
      await failed(relayed());
      nothingSent();
    },
  );

  it("takes only the machine and the port of RELAY_URL", () => {
    for (const address of ["http://127.0.0.1:8000", "http://127.0.0.1:8000/", "http://name:word@127.0.0.1:8000/internal/relay?x=1"]) {
      vi.stubEnv("RELAY_URL", address);
      expect(relayAddress()).toBe("http://127.0.0.1:8000/internal/relay/v1/messages");
    }
  });

  it("says what is wrong with a relay and never quotes it", () => {
    expect(relayProblem({ pair: "minimax-flash", ticket: TICKET }, "MiniMax-M3.1-Flash-Preview")).toBeUndefined();
    for (const relay of [{ pair: "secret-word", ticket: TICKET }, { pair: "minimax-flash", ticket: "secret-word" }]) {
      expect(relayProblem(relay, "MiniMax-M3.1-Flash-Preview")).not.toMatch(/secret-word|relay-v1/);
    }
  });

  it("works without our key", async () => {
    vi.stubEnv("MINIMAX_API_KEY", undefined);
    const { accepted, trace } = await runGoal(relayed());
    expect(accepted).toEqual({});
    expect(trace).toMatchObject({ provider: "minimax", stop_reason: "accepted", thinking_sent: "adaptive:low", tokens: { input: 10, output: 20 } });
    expect(two.minimax).toHaveLength(0);
    expect(two.relay.map((got) => [got.path, got.headers["x-api-key"], got.headers.authorization])).toEqual([["/internal/relay/v1/messages", TICKET, undefined]]);
  });

  it("asks no more once an answer is accepted", async () => {
    const asked = vi.fn(globalThis.fetch);
    vi.stubGlobal("fetch", asked);
    await runGoal(relayed());
    await new Promise((ready) => setTimeout(ready, 20));
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("does not follow the relay to another address", async () => {
    withoutWaits();
    two.answers.relay = () => ({ status: 307, headers: { location: "https://api.minimax.io/anthropic/v1/messages" }, text: "" });
    expect((await failed(relayed())).trace?.provider_error?.code).toBe("OWN_KEY_UNAVAILABLE");
    expect(two.minimax).toHaveLength(0);
  });

  it("sums up a long talk through the relay too", async () => {
    // Near the end of the context the library sums the talk up, in a call of its own, for which it looks up a key itself.
    const talk = [
      answerOf([{ text: "y".repeat(120_000) }, { tool: "submit", args: '{"candidate_json":"no"}' }]),
      answerOf([{ text: "well" }], { input: 985_000, output: 1 }),
      answerOf([{ text: "a summary" }]),
      answerOf([{ tool: "submit", args: '{"candidate_json":"{}"}' }]),
    ];
    two.answers.relay = (_got, all) => ({ text: talk[all.length - 1]! });
    await runGoal(relayed({ userPrompt: "x".repeat(1_100_000) }));
    expect(two.relay.map((got) => [Boolean(got.body.tools), got.headers["x-api-key"]])).toEqual([true, true, false, true].map((tools) => [tools, TICKET]));
    expect(two.minimax).toHaveLength(0);
  });

  it("never mixes 20 runs on own keys with 20 on ours at the same time", async () => {
    // Each run is refused once, so that every one of them makes two calls; the calls of all runs cross.
    const slow = async function* (reply: Reply) {
      for (const part of String(reply.text).split(/(?<=\n\n)/)) {
        await new Promise((ready) => setTimeout(ready, Math.random() * 4));
        yield part;
      }
    };
    const answer = (got: { body: { messages: unknown[] } }) => ({ text: slow(submits(got.body.messages.length === 1 ? "no" : "{}")) });
    two.answers.relay = answer;
    two.answers.minimax = answer;
    const ours = (n: number) => goal({ runId: `ours-${n}`, userPrompt: `on our key, number ${n};` });
    const own = (n: number) => relayed({ runId: `own-${n}`, userPrompt: `on an own key, number ${n};`, relay: { pair: "minimax-flash", ticket: ticketFor(n) } });
    const traces = await Promise.all(Array.from({ length: 40 }, (_, i) => runGoal(i % 2 ? ours(i) : own(i)).then((run) => run.trace)));
    expect(traces.map((trace) => trace.submits)).toEqual(Array(40).fill(2));
    expect([toAcceptance(two.minimax).length, two.relay.length]).toEqual([40, 40]);
    for (const got of two.minimax) {
      expect(got.text).toContain("on our key, number");
      expect(got.headers["x-api-key"]).toBe(OUR_KEY);
      expect(JSON.stringify(got)).not.toContain("relay-v1");
    }
    for (const got of two.relay) {
      expect(got.headers["x-api-key"]).toBe(ticketFor(/on an own key, number (\d+);/.exec(got.text)![1]!));
      expect(JSON.stringify(got)).not.toContain(OUR_KEY);
    }
    expect(JSON.stringify(traces)).not.toContain("relay-v1");
  });
});

describe("what a run on an own key sends", () => {
  /** The same run on our key and on an own key, with the same answers: every request and the trace are the same. */
  async function both(answer: Answer, overrides: Partial<GoalRunRequest> = {}): Promise<GoalTrace> {
    two.answers.relay = answer;
    two.answers.minimax = answer;
    const ours = await runGoal(goal(overrides));
    const own = await runGoal(relayed(overrides));
    expect(two.relay.map((got) => got.text)).toEqual(toAcceptance(two.minimax).map((got) => got.text));
    const same = (trace: GoalTrace) => ({ ...trace, session_id: "", latency_ms: 0, tool_calls: trace.tool_calls.map((call) => ({ ...call, ms: 0 })) });
    expect(same(own.trace)).toEqual(same(ours.trace));
    return own.trace;
  }

  it.each(THINKING_LEVELS)("is, letter for letter, what one on our key sends (thinking %s)", async (thinking) => {
    // Three calls: what the model thought, said and called goes back with the next one.
    await both(
      (_got, all) => ({ text: answerOf([{ thinking: "I think “so” 日本" }, { text: "Here:" }, { tool: "submit", args: JSON.stringify({ candidate_json: all.length < 3 ? "no" : "{}" }) }], { piece: 1 + all.length }) }),
      { thinking },
    );
    expect(two.relay).toHaveLength(3);
  });

  it("holds the pictures that a tool shows, and thoughts that the provider has hidden", async () => {
    const tools = [submitTool, { ...submitTool, name: "look", parameters: Type.Object({}), execute: async () => ({ text: "Look:", images: [{ mimeType: "image/png" as const, data: "UElDVFVSRQ==" }] }) }];
    const hidden = frame("content_block_start", { index: 0, content_block: { type: "redacted_thinking", data: "SElEREVO" } }) + frame("content_block_stop", { index: 0 });
    const look = answerOf([{ text: "x" }, { tool: "look", args: "{}" }]).replace(/event: content_block_start[^]*?event: content_block_stop\n.*\n\n/, () => hidden);
    await both((_got, all) => (all.length === 1 ? { text: look } : submits("{}")), { tools, allowImages: true, thinking: "high" });
    expect(two.relay[1]!.text).toContain("UElDVFVSRQ==");
    expect(two.relay[1]!.text).toContain("SElEREVO");
  });

  it("is counted as on our key: all four numbers, from both places where they stand", async () => {
    const usage = { input_tokens: 11, cache_read_input_tokens: 7, cache_creation_input_tokens: 5, output_tokens: 1 };
    const answer = (last: object) => submits("{}").text.toString().replace(/"usage":{"input_tokens":10,"output_tokens":0}/, () => `"usage":${JSON.stringify(usage)}`).replace(/"usage":{"output_tokens":20}/, () => `"usage":${JSON.stringify(last)}`);
    expect((await both(() => ({ text: answer({ output_tokens: 20 }) }))).tokens).toMatchObject({ input: 11, cache_read: 7, cache_write: 5, output: 20 });
    expect((await both(() => ({ text: answer({ input_tokens: 13, cache_read_input_tokens: 8, cache_creation_input_tokens: 6, output_tokens: 20 }) }))).tokens).toMatchObject({ input: 13, cache_read: 8, cache_write: 6, output: 20 });
  });

  it.each(["", frame("message_delta", { delta: {}, usage: { output_tokens: 20 } })])("a call that was cut off at the limit is not carried out %#", async (more) => {
    const cut = submits('{"cut":1}', { stop: "max_tokens" }).text.toString();
    const trace = await both((_got, all) => (all.length === 1 ? { text: cut.replace("event: message_stop", () => `${more}event: message_stop`) } : submits("{}")));
    expect(two.relay).toHaveLength(2);
    expect(trace.submits).toBe(1); // the second one: "both" compares the rest with a run on our key
  });

  it("reads an answer as ours does in which each block has the number of the one before, and each gets a piece and an end too late", async () => {
    const late = frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "LATE" } }) + frame("content_block_stop", { index: 0 });
    const text = answerOf([{ thinking: "hm" }, { text: "Here:" }, { tool: "submit", args: '{"candidate_json":"no"}' }])
      .replaceAll(/"index":\d/g, '"index":0')
      .replaceAll(/event: content_block_stop\n.*\n\n/g, (end) => end + late);
    await both((_got, all) => (all.length === 1 ? { text } : submits("{}")));
    expect(two.relay).toHaveLength(2);
    expect(two.relay[1]!.text).toContain("Here:");
    expect(two.relay[1]!.text).not.toContain("LATE");
  });

  it("has only fields that the tab lets through, and a pair and a model that it knows", async () => {
    await runGoal(relayed({ thinking: "high" }));
    const read = (file: string) => readFileSync(new URL(`../../../frontend/lib/ownKey/${file}`, import.meta.url), "utf8");
    const fields = [.../const FIELDS = new Set\(\[([^\]]+)\]\)/.exec(read("relayTab.ts"))![1]!.matchAll(/"(\w+)"/g)].map((match) => match[1]);
    expect(fields).toContain("messages");
    expect(fields).toEqual(expect.arrayContaining(Object.keys(two.relay[0]!.body)));
    expect(read("pairs.ts")).toContain('"minimax-flash"');
    expect(read("pairs.ts")).toContain(`"${two.relay[0]!.body.model as string}"`);
  });
});

describe("what each refusal becomes", () => {
  // [the relay's status and type, our code, how many times it is asked]
  it.each([
    [599, "relay_tab_gone", "OWN_KEY_AWAY", 1],
    [401, "key_missing", "OWN_KEY_AWAY", 1],
    [401, "authentication_error", "OWN_KEY_WRONG", 1],
    [403, "permission_error", "OWN_KEY_WRONG", 1],
    [402, "billing_error", "OWN_KEY_NO_CREDIT", 1],
    [402, "http_402", "OWN_KEY_NO_CREDIT", 1],
    [429, "rate_limit_error", "OWN_KEY_LIMIT", 3],
    [429, "http_429", "OWN_KEY_LIMIT", 3],
    [429, "tab_limit", "OWN_KEY_UNAVAILABLE", 3],
    [503, "relay_tab_lost", "OWN_KEY_UNAVAILABLE", 3],
    [503, "relay_silent", "OWN_KEY_UNAVAILABLE", 3],
    [502, "api_error", "OWN_KEY_UNAVAILABLE", 3],
    [502, "not_a_stream", "OWN_KEY_UNAVAILABLE", 3],
    [502, "stream_ended_early", "OWN_KEY_UNAVAILABLE", 3],
    [502, "provider_unreachable", "OWN_KEY_UNAVAILABLE", 3],
    [529, "overloaded_error", "OWN_KEY_UNAVAILABLE", 3],
    [504, "http_504", "OWN_KEY_UNAVAILABLE", 3],
    [401, "http_401", "OWN_KEY_UNAVAILABLE", 1],
    [403, "http_403", "OWN_KEY_UNAVAILABLE", 1],
    [404, "http_404", "OWN_KEY_UNAVAILABLE", 1],
    [404, "not_found_error", "OWN_KEY_UNAVAILABLE", 1],
    [400, "invalid_request_error", "OWN_KEY_BAD_REQUEST", 1],
    [413, "http_413", "OWN_KEY_BAD_REQUEST", 1],
  ])("%i %s", async (status, type, code, tries) => {
    withoutWaits();
    two.answers.relay = () => relayError(status, type, "WORDS of a stranger: 503 timeout, billing");
    const { message, trace } = await failed(relayed());
    expect(trace).toMatchObject({ stop_reason: "provider_error", provider_error: { code, type, http_status: status } });
    expect(two.relay).toHaveLength(tries);
    expect(message + JSON.stringify(trace)).not.toMatch(/WORDS|stranger|relay-v1/);
  });

  it.each([
    [404, "OWN_KEY_CLOSED", 1],
    [400, "OWN_KEY_BAD_REQUEST", 1],
    [413, "OWN_KEY_BAD_REQUEST", 1],
    [500, "OWN_KEY_UNAVAILABLE", 3],
    [502, "OWN_KEY_UNAVAILABLE", 3],
  ])("the relay's own HTTP %i", async (status, code, tries) => {
    withoutWaits();
    two.answers.relay = () => plainError(status, "rate_limit_error", "WORDS billing");
    const { message, trace } = await failed(relayed());
    expect(trace).toMatchObject({ stop_reason: "provider_error", provider_error: { code, http_status: status } });
    expect(two.relay).toHaveLength(tries);
    expect(message + JSON.stringify(trace)).not.toContain("WORDS");
  });

  it("an API that is away for a moment is asked again", async () => {
    withoutWaits();
    const plain = globalThis.fetch;
    let asked = 0;
    vi.stubGlobal("fetch", ((...args: Parameters<typeof fetch>) => (++asked < 3 ? Promise.reject(new TypeError("fetch failed: WORDS")) : plain(...args))) as typeof fetch);
    expect((await runGoal(relayed())).accepted).toEqual({});
    asked = -10;
    const { message, trace } = await failed(relayed());
    expect(trace?.provider_error).toMatchObject({ code: "OWN_KEY_UNAVAILABLE", type: "relay_unreachable" });
    expect(message + JSON.stringify(trace)).not.toContain("WORDS");
  });

  it("says why the last call failed, not the first", async () => {
    withoutWaits();
    two.answers.relay = (_got, all) => (all.length === 1 ? relayError(529, "overloaded_error") : relayError(402, "billing_error"));
    const { trace } = await failed(relayed());
    expect(trace).toMatchObject({ provider_error: { code: "OWN_KEY_NO_CREDIT", type: "billing_error", http_status: 402 } });
    expect(two.relay).toHaveLength(2);
  });

  it("a type that is in no list is not repeated", async () => {
    two.answers.relay = () => relayError(500, "WORDS_error");
    const { message, trace } = await failed(relayed());
    expect(trace?.provider_error).toMatchObject({ code: "OWN_KEY_UNAVAILABLE", type: "unknown" });
    expect(message + JSON.stringify(trace)).not.toContain("WORDS");
  });
});

describe("an invented answer", () => {
  it("costs no more than a goal may", async () => {
    two.answers.relay = () => submits("no", { output: 16_000 });
    const { trace } = await failed(relayed({ limits: { ...goal().limits, maxCostUsd: 0.001 } }));
    expect(trace).toMatchObject({ stop_reason: "limit", error: "cost limit ($0.001)" });
    expect(two.relay).toHaveLength(1);
  });

  const start = (usage: object) => frame("message_start", { message: { id: "WORDS", usage } });
  const good = answerOf([{ tool: "submit", args: '{"candidate_json":"{}"}' }]);
  const text = (index: unknown) => frame("content_block_start", { index, content_block: { type: "text", text: "" } });
  const says = (index: unknown) => frame("content_block_delta", { index, delta: { type: "text_delta", text: "x" } });
  const closes = (index: unknown) => frame("content_block_stop", { index });
  /** Pieces that fit nowhere, before a good answer (its only block has the number 0). They could hide something in the tab's sight. */
  const with9 = (...frames: string[]) => () => ({ text: good.replace("event: content_block_start", () => `${frames.join("")}event: content_block_start`) });
  const unusable: [string, () => Reply][] = [
    ["a block whose number is a text", with9(text("9"))],
    ["a block without a number", with9(text(undefined))],
    ["a block whose number is not whole", with9(text(9.5))],
    ["a piece whose number is a text", with9(text(9), says("9"))],
    ["an end whose number is a text", with9(text(9), closes("9"))],
    ["a block that starts again while it is open", with9(text(9), text(9))],
    ["a block that starts again after its end, and then once more while it is open", with9(text(9), closes(9), text(9), text(9))],
    ["a block of an unknown type that starts again", with9(frame("content_block_start", { index: 9, content_block: { type: "new" } }), text(9))],
    ["a piece of a block that never started", with9(says(9))],
    ["negative output", () => submits("{}", { output: -5_000_000_000 })],
    ["more output than was asked for", () => submits("{}", { output: 17_601 })],
    ["endless output", () => submits("{}", { output: 1e300 })],
    ["half a token", () => submits("{}", { output: 1.5 })],
    ["output as a text", () => submits("{}", { output: "20" })],
    ["more input than the request has bytes", () => submits("{}", { input: 1_000_000 })],
    ["negative input", () => submits("{}", { input: -1 })],
    ["more input from the cache than the request has bytes", () => ({ text: start({ input_tokens: 1, cache_read_input_tokens: 1e9 }) + good.slice(good.indexOf("event: content_block_start")) })],
    ["arguments that are too long", () => submits("x".repeat(MAX_LETTERS), { piece: 5000 })],
    ["a text that is too long", () => ({ text: answerOf([{ text: "x".repeat(MAX_LETTERS + 1) }]) })],
    ["too many frames", () => ({ text: start({}) + frame("ping").repeat(125_000) })],
    ["too many bytes", () => ({ text: `: ${"x".repeat(1_000_000)}\n\n`.repeat(16) + good })],
    ["too many blocks", () => ({ text: answerOf(Array.from({ length: 101 }, () => ({ tool: "submit", args: "{}" }))) })],
    ["an unknown reason to stop", () => ({ text: answerOf([{ text: "x" }], { stop: "WORDS: timeout" }) })],
    ["a refusal in the provider's words", () => ({ text: start({}) + frame("message_delta", { delta: { stop_reason: "refusal", stop_details: { explanation: "WORDS: timeout" } } }) + frame("message_stop") })],
    ["a start without a message", () => ({ text: frame("message_start") + frame("message_stop") })],
    ["a piece that is no text", () => ({ text: start({}) + frame("content_block_start", { index: 0, content_block: { type: "text" } }) + frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: { WORDS: 1 } } }) + frame("message_stop") })],
    ["a tool without a name", () => ({ text: start({}) + frame("content_block_start", { index: 0, content_block: { type: "tool_use", id: "t" } }) + frame("message_stop") })],
    ["no JSON", () => ({ text: "event: message_start\ndata: WORDS\n\n" })],
  ];
  it.each(unusable)("%s: the run fails, and is not asked again", async (_name, answer) => {
    two.answers.relay = answer;
    const { message, trace } = await failed(relayed());
    expect(trace).toMatchObject({ stop_reason: "provider_error", provider_error: { code: "OWN_KEY_BAD_ANSWER", type: "unusable_answer" } });
    expect(two.relay).toHaveLength(1);
    expect(message + JSON.stringify(trace)).not.toMatch(/WORDS|xxx/);
    for (const count of Object.values(trace!.tokens)) expect(count).toBeGreaterThanOrEqual(0);
    expect(trace!.cost_usd).toBeGreaterThanOrEqual(0);
  });

  it("an answer that breaks off is asked for again, and what it said it cost still counts", async () => {
    withoutWaits();
    two.answers.relay = () => ({ text: start({ input_tokens: 10 }) });
    const { trace } = await failed(relayed());
    expect(trace).toMatchObject({ provider_error: { code: "OWN_KEY_UNAVAILABLE", type: "stream_ended_early" }, tokens: { input: 30 } });
    expect(two.relay).toHaveLength(3);
  });

  it("may hold blocks, pieces and events that we don't know: they are left out", async () => {
    const news = [
      frame("news", { index: "9" }),
      frame("content_block_start", { index: 9, content_block: { type: "new" } }),
      frame("content_block_delta", { index: 9, delta: { type: "new_delta", new: "x" } }),
      closes(9),
      text(8),
      frame("content_block_delta", { index: 8, delta: { type: "new_delta", new: "x" } }),
      closes(8),
    ];
    two.answers.relay = with9(...news);
    expect((await runGoal(relayed())).accepted).toEqual({});
  });

  it("may break off in the middle of a letter", async () => {
    const [before, after] = submits('{"a":"日"}').text.toString().split("日") as [string, string];
    const letter = Buffer.from("日");
    two.answers.relay = () => ({
      text: (async function* () {
        for (const piece of [Buffer.concat([Buffer.from(before), letter.subarray(0, 1)]), letter.subarray(1, 2), Buffer.concat([letter.subarray(2), Buffer.from(after)])]) {
          yield piece;
          await new Promise((ready) => setTimeout(ready, 30));
        }
      })(),
    });
    expect((await runGoal(relayed())).accepted).toEqual({ a: "日" });
  });

  it("hangs up when it has read enough", async () => {
    two.answers.relay = () => ({
      text: (async function* () {
        for (;;) yield start({}) + frame("content_block_start", { index: 0, content_block: { type: "text" } }) + frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "x".repeat(50_000) } });
      })(),
    });
    await failed(relayed());
    await vi.waitFor(() => expect(two.relay[0]!.closed).toBe(true));
  });

  it("reads arguments in the smallest pieces without delay", async () => {
    // One letter in each frame. The library alone parses everything again at each piece: minutes for this one.
    two.answers.relay = () => submits(JSON.stringify("x".repeat(60_000)), { piece: 1 });
    const began = performance.now();
    expect((await runGoal(relayed())).accepted).toBe("x".repeat(60_000));
    expect(performance.now() - began).toBeLessThan(10_000);
  });

  it("does not take an answer that passes the submit tool by", async () => {
    // Without the tool there is no check of the argument's length.
    two.answers.relay = (_got, all) => (all.length === 1 ? { text: answerOf([{ text: '{"by":"text"}' }]) } : submits('{"by":"tool"}'));
    const { accepted, trace } = await runGoal(relayed());
    expect(accepted).toEqual({ by: "tool" });
    expect(trace).toMatchObject({ nudges: 1, text_fallback_used: false });
  });

  it("leaves nothing of what was written in the trace of a failed run", async () => {
    const tools = [{ ...submitTool, execute: async (args: Record<string, unknown>) => { throw new SyntaxError(`Invalid regular expression: ${String(args.candidate_json)}`); } }];
    two.answers.relay = (_got, all) => (all.length === 1 ? submits("WORDS") : { text: answerOf([{ text: "WORDS" }]) });
    const { trace } = await failed(relayed({ tools }));
    expect(trace).toMatchObject({ stop_reason: "no_submission", tool_calls: [{ ok: false, note: "error" }] });
    expect(JSON.stringify(trace)).not.toContain("WORDS");
  });

  it("shortens a note that quotes the answer", async () => {
    const tools = [{ ...submitTool, execute: async () => ({ text: "ok", accepted: {}, note: "errors=1 ".repeat(1000) }) }];
    expect((await runGoal(relayed({ tools }))).trace.tool_calls[0]!.note!.length).toBeLessThanOrEqual(300);
  });
});

describe("the time of a run on an own key", () => {
  it("has a limit of its own, also when the tab only says that it is there", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    two.answers.relay = () => ({
      text: (async function* () {
        for (;;) {
          yield ": waiting\n\n";
          await new Promise((ready) => setImmediate(ready));
        }
      })(),
    });
    const run = failed(relayed({ limits: { ...goal().limits, timeoutMs: 25 * 60_000 } }));
    await vi.waitFor(async () => (await vi.advanceTimersByTimeAsync(1), expect(two.relay).toHaveLength(1)), { interval: 5 });
    await vi.advanceTimersByTimeAsync(12 * 60_000 - 1000);
    expect(two.relay[0]!.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await run).trace).toMatchObject({ stop_reason: "timeout" });
  });

  it("ends when the server says so", async () => {
    const stop = new AbortController();
    two.answers.relay = () => ({ text: (async function* () { yield ": waiting\n\n"; setTimeout(() => stop.abort(), 5); await new Promise(() => {}); })() });
    expect((await failed(relayed({ signal: stop.signal }))).trace).toMatchObject({ stop_reason: "cancelled" });
    await vi.waitFor(() => expect(two.relay[0]!.closed).toBe(true));
  });

  // fetch() holds its own link to the signal so weakly that it is gone after the first garbage collection of a long answer.
  it("ends also after a garbage collection in the middle of an answer", async () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const stop = new AbortController();
    two.answers.relay = () => ({ text: (async function* () { yield ": waiting\n\n"; await new Promise(() => {}); })() });
    const run = failed(relayed({ signal: stop.signal }));
    await vi.waitFor(() => expect(two.relay).toHaveLength(1));
    for (let i = 0; i < 3; i += 1) (await new Promise((ready) => setTimeout(ready, 50)), collect());
    stop.abort();
    await vi.waitFor(() => expect(two.relay[0]!.closed).toBe(true));
    expect((await run).trace).toMatchObject({ stop_reason: "cancelled" });
  });
});
