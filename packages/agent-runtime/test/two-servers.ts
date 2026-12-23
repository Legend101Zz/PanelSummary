/**
 * Two servers on this machine for the tests of runs on a person's own key: MiniMax, as a run on our key reaches it, and our relay.
 * Each writes down what it was sent. A request to anywhere else throws, so no test can leave this machine.
 */
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

import { Type } from "typebox";
import { vi } from "vitest";

import { FLASH_MODEL, type GoalRunRequest, type GoalTool } from "../src/index.js";

export const OUR_KEY = "made-up-key-of-the-site-0123456789";
export const ticketFor = (person: number | string) => `relay-v1|${String(person).padStart(24, "a")}|${"e".repeat(24)}|minimax-flash|1800000000|${"5".repeat(64)}`;

/** What a server was sent. `closed` turns true when the caller has gone before the answer was whole. */
export interface Got {
  path: string;
  headers: IncomingHttpHeaders;
  text: string;
  body: { max_tokens: number; messages: { role: string; content: unknown }[]; [field: string]: unknown };
  closed: boolean;
}
export interface Reply {
  status?: number;
  type?: string;
  headers?: Record<string, string>;
  /** An answer in one piece, or in several, as they come. */
  text: string | AsyncIterable<string | Buffer>;
}
export type Answer = (got: Got, all: Got[]) => Reply;

export const frame = (type: string, rest: object = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`;
/** The error that ends a call, as our API writes it (backend/app/relay.py, `_error`). */
export const relayError = (status: number, type: string, message = "The call was refused."): Reply => ({
  text: `event: error\ndata: ${JSON.stringify({ type: "error", status, error: { type, message } })}\n\n`,
});
/** The error of a provider that is asked directly. */
export const plainError = (status: number, type: string, message: string): Reply => ({ status, type: "application/json", text: JSON.stringify({ type: "error", error: { type, message } }) });

type Block = { text: string } | { thinking: string } | { tool: string; args: string };
/** A whole answer. `piece`: how many letters of a tool's arguments stand in one frame. */
export function answerOf(blocks: Block[], { piece = 40, stop, input = 10, output = 20 }: { piece?: number; stop?: string; input?: unknown; output?: unknown } = {}): string {
  const out = [frame("message_start", { message: { id: "m1", usage: { input_tokens: input, output_tokens: 0 } } })];
  blocks.forEach((block, index) => {
    const [start, deltas] =
      "tool" in block
        ? [{ type: "tool_use", id: `t${index}`, name: block.tool, input: {} }, (block.args.match(new RegExp(`[^]{1,${piece}}`, "g")) ?? []).map((partial_json) => ({ type: "input_json_delta", partial_json }))]
        : "text" in block
          ? [{ type: "text", text: "" }, [{ type: "text_delta", text: block.text }]]
          : [{ type: "thinking", thinking: "" }, [{ type: "thinking_delta", thinking: block.thinking }, { type: "signature_delta", signature: "c2ln" }]];
    out.push(frame("content_block_start", { index, content_block: start }), ...deltas.map((delta) => frame("content_block_delta", { index, delta })), frame("content_block_stop", { index }));
  });
  const reason = stop ?? (blocks.some((block) => "tool" in block) ? "tool_use" : "end_turn");
  return [...out, frame("message_delta", { delta: { stop_reason: reason }, usage: { output_tokens: output } }), frame("message_stop")].join("");
}
export const submits = (candidate: string, more: Parameters<typeof answerOf>[1] = {}): Reply => ({ text: answerOf([{ thinking: "hm" }, { tool: "submit", args: JSON.stringify({ candidate_json: candidate }) }], more) });

/**
 * On our key the library can begin one more call after the accepted answer, before the goal stops it. No real provider is fast enough to
 * answer that one, and here it would be counted now and then. So it gets no answer and stands in a list of its own, `late`: a run on
 * an own key must leave that one empty too.
 */
const afterAcceptance = (got: Got) => JSON.stringify(got.body.messages ?? "").includes("ACCEPTED");

async function listen(answer: () => Answer, isLate: (got: Got) => boolean = () => false) {
  const got: Got[] = [];
  const late: Got[] = [];
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const text = Buffer.concat(parts).toString("utf8");
    const one: Got = { path: request.url!, headers: request.headers, text, body: text ? JSON.parse(text) : {}, closed: false };
    if (isLate(one)) return void late.push(one);
    got.push(one);
    response.on("close", () => (one.closed = !response.writableFinished));
    const reply = answer()(one, got);
    response.writeHead(reply.status ?? 200, { "content-type": reply.type ?? "text/event-stream", ...reply.headers });
    if (typeof reply.text === "string") return void response.end(reply.text);
    for await (const piece of reply.text) {
      if (response.destroyed) return;
      if (!response.write(piece)) await new Promise((ready) => (response.once("drain", ready), response.once("close", ready)));
    }
    response.end();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return { got, late, port: (server.address() as AddressInfo).port, close: () => new Promise((closed) => (server.close(closed), server.closeAllConnections())) };
}

/** Starts both, points the runtime at them, and sets our key. `end` puts everything back. */
export async function twoServers() {
  const answers: { minimax: Answer; relay: Answer } = { minimax: () => submits("{}"), relay: () => submits("{}") };
  const [minimax, relay] = await Promise.all([listen(() => answers.minimax, afterAcceptance), listen(() => answers.relay)]);
  const plain = globalThis.fetch;
  const refused: string[] = [];
  vi.stubEnv("MINIMAX_API_KEY", OUR_KEY);
  vi.stubEnv("RELAY_URL", `http://127.0.0.1:${relay.port}`);
  vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin === "https://api.minimax.io") return plain(`http://127.0.0.1:${minimax.port}${url.pathname}`, init);
    if (url.origin === `http://127.0.0.1:${relay.port}`) return plain(url, init);
    refused.push(url.href);
    throw new Error(`a test asked for ${url.href}`);
  }) as typeof fetch);
  return {
    answers,
    minimax: minimax.got,
    /** Calls to the first server after an accepted answer (see afterAcceptance). */
    late: minimax.late,
    relay: relay.got,
    /** Addresses outside the two servers that somebody asked for. */
    refused,
    relayPort: relay.port,
    end: async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await Promise.all([minimax.close(), relay.close()]);
    },
  };
}

export const submitTool: GoalTool = {
  name: "submit",
  description: "submit",
  parameters: Type.Object({ candidate_json: Type.String({ minLength: 2, maxLength: 400_000 }) }),
  execute: async (args) => (args.candidate_json === "no" ? { text: "REJECTED: again", note: "errors=1" } : { text: "ACCEPTED", accepted: JSON.parse(String(args.candidate_json)) }),
};
export const goal = (overrides: Partial<GoalRunRequest> = {}): GoalRunRequest => ({
  goalType: "TEST",
  runId: "run-1",
  model: FLASH_MODEL,
  thinking: "off",
  skill: { name: "test", version: "1.0.0", content: "Submit {}.", contentHash: "0" },
  userPrompt: "go",
  tools: [submitTool],
  submitTool: "submit",
  limits: { maxTurns: 6, maxToolCalls: 6, maxSubmits: 4, maxOutputTokens: 16_000, maxCostUsd: 1, timeoutMs: 60_000 },
  allowImages: false,
  textFallbackArgument: "candidate_json",
  ...overrides,
});
