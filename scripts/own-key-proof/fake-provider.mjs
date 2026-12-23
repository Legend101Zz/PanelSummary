/**
 * The model provider of the proof: a server on this machine that answers in MiniMax's stream form with the saved
 * answers of a replay package. It asks no model. Each request it gets goes into a file as it came, key and all: that is
 * what the outside would have seen.
 */
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const PIECE_OF_ANSWER = 60; // characters in one stream frame

/** What the goal of a request is, and the tool it has to call next, with the saved answer as its argument. */
function answerFor(body, saved) {
  const tools = new Set((body.tools ?? []).map((tool) => tool.name));
  if (tools.has("submit_understanding")) return { goal: "understanding", tool: "submit_understanding", answer: saved("understanding.json") };
  if (tools.has("submit_plan")) {
    const { page_budget: _ours, ...plan } = saved("plan.json");
    return { goal: "plan", tool: "submit_plan", answer: plan };
  }
  if (tools.has("submit_page")) {
    const page = Number(/Write and stage page (\d+) of/.exec(JSON.stringify(body.messages[0]))?.[1]);
    const { spec } = saved(`judge/page-${String(page).padStart(2, "0")}.json`);
    const replies = body.messages.slice(1);
    // Today's checks refuse a line of three saved pages. The tool says "move the line to a caption": done so in each panel it named.
    const refused = new Set(Array.from(JSON.stringify(replies).matchAll(/\[ERROR \w+\] panel (\w+)/g), (match) => match[1]));
    for (const panel of spec.panels.filter(({ id }) => refused.has(id))) {
      panel.text = panel.text.map(({ speaker: _none, ...text }) => ({ ...text, kind: text.kind === "speech" ? "narration" : text.kind }));
    }
    // First a preview, as the model does: its picture then goes to the provider with the next request.
    return { goal: `page ${page}`, tool: replies.length === 0 ? "preview_page" : "submit_page", answer: spec };
  }
  throw new Error(`no saved answer for a request with the tools ${[...tools].join(", ") || "(none)"}`);
}

/** The good answer, as the list of its frames: [event, data]. `rewrite` may change the text of the tool's arguments. */
export function framesOf(body, { tool, answer, rewrite = (text) => text }, bytes, piece = PIECE_OF_ANSWER) {
  const usage = { input_tokens: Math.round(bytes / 4), output_tokens: 0, cache_read_input_tokens: 0 };
  const text = rewrite(JSON.stringify({ candidate_json: JSON.stringify(answer) }));
  const pieces = Array.from({ length: Math.ceil(text.length / piece) }, (_, i) => text.slice(i * piece, (i + 1) * piece));
  return [
    ["message_start", { message: { id: "msg_fake", type: "message", role: "assistant", model: body.model, content: [], usage } }],
    ["content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } }],
    ["content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "A saved answer." } }],
    ["content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "c2F2ZWQ=" } }],
    ["content_block_stop", { index: 0 }],
    ["content_block_start", { index: 1, content_block: { type: "tool_use", id: `toolu_${body.messages.length}`, name: tool, input: {} } }],
    ...pieces.map((partial_json) => ["content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json } }]),
    ["content_block_stop", { index: 1 }],
    ["message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: Math.round(text.length / 4) } }],
    ["message_stop", {}],
  ];
}
/** A frame can also be a text, which goes out as it is. */
const written = (frame) => (typeof frame === "string" ? frame : `event: ${frame[0]}\ndata: ${JSON.stringify({ type: frame[0], ...frame[1] })}\n\n`);

/** An error as the provider sends it. */
export const refusal = (status, type, message) => ({ status, headers: { "content-type": "application/json" }, content: JSON.stringify({ type: "error", error: { type, message } }) });

/** Trouble for the first call of one goal only. */
export function once(goal, change) {
  let done = false;
  return (call) => (call.goal !== goal || done ? undefined : ((done = true), change));
}

/**
 * `record`: the file for the requests. `trouble`: is asked at each call, with the entry of `calls`, and may answer with a function
 * that changes the good answer `{ status, reason, headers, frames }`; it can also give `content` in the place of the frames, or
 * `held: true`, which sends one half of the frames and then nothing more.
 *
 * `calls` has one entry for each request: when it came, its path, its status, the key it carried, its goal, a hash of what was asked (without
 * `word`, which is another in each run), and whether the connection is `over`. `held` is the held call, once it has its half.
 * On the site's key the agent library sometimes begins one more call when the answer is accepted, and the worker cuts it off at once.
 * No provider is quicker than that, so such a call is `tooLate` and gets no answer.
 */
export async function startProvider({ replay, record, word, trouble = () => undefined }) {
  const saved = (file) => JSON.parse(readFileSync(path.join(replay, file), "utf8"));
  const file = openSync(record, "a", 0o600);
  const calls = [];
  let theHeldOne;
  const server = createServer(async (request, response) => {
    const call = { at: Date.now(), path: request.url, status: 0, key: request.headers["x-api-key"] ?? request.headers.authorization?.replace(/^Bearer /, ""), over: false };
    calls.push(call);
    response.once("close", () => (call.over = true));
    const send = ({ status, reason, headers, frames, content = frames.map(written).join(""), held }) => {
      call.status = status;
      response.writeHead(status, reason, headers);
      if (!held) return response.end(content);
      response.write(frames.slice(0, frames.length / 2).map(written).join(""), () => (theHeldOne = call));
    };
    try {
      const parts = [];
      for await (const part of request) parts.push(part);
      const raw = Buffer.concat(parts);
      const head = `\n>>> ${request.method} ${request.url}\n${request.rawHeaders.map((text, i) => text + (i % 2 ? "\n" : ": ")).join("")}\n`;
      writeSync(file, Buffer.concat([Buffer.from(head), raw]));
      if (request.method !== "POST" || request.url !== "/anthropic/v1/messages") return send(refusal(404, "not_found_error", "no such address"));
      if (!call.key) return send(refusal(401, "authentication_error", "no key"));
      const body = JSON.parse(raw.toString("utf8"));
      const next = answerFor(body, saved);
      Object.assign(call, { goal: next.goal, asked: createHash("sha256").update(JSON.stringify(body).replaceAll(word, "WORD")).digest("hex") });
      call.tooLate = JSON.stringify(body.messages.at(-1)).includes('"ACCEPTED');
      if (call.tooLate) return undefined;
      const good = { status: 200, headers: { "content-type": "text/event-stream" }, frames: framesOf(body, next, raw.length) };
      return send({ ...good, ...trouble(call)?.(good, { body, next, bytes: raw.length }) });
    } catch (problem) {
      return send(refusal(500, "api_error", `the fake provider: ${problem.message}`));
    }
  });
  await new Promise((ready, failed) => server.once("error", failed).listen(0, "127.0.0.1", ready));
  return {
    port: server.address().port,
    calls,
    get held() {
      return theHeldOne;
    },
    close: () =>
      new Promise((closed) => {
        server.close(() => (closeSync(file), closed()));
        server.closeAllConnections();
      }),
  };
}
