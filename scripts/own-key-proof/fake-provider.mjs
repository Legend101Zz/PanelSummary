/**
 * The model provider of the proof: a server on this machine that answers in MiniMax's stream form with the saved
 * answers of a replay package. It asks no model. Each request it gets goes into a file as it came, key and all: that is
 * what the outside would have seen.
 */
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const PIECE_OF_ANSWER = 60; // characters in one stream frame

/** The tool the goal has to call next, with the saved answer as its argument. */
function answerFor(body, saved) {
  const tools = new Set((body.tools ?? []).map((tool) => tool.name));
  if (tools.has("submit_understanding")) return { name: "submit_understanding", answer: saved("understanding.json") };
  if (tools.has("submit_plan")) {
    const { page_budget: _ours, ...plan } = saved("plan.json");
    return { name: "submit_plan", answer: plan };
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
    return { name: replies.length === 0 ? "preview_page" : "submit_page", answer: spec, page };
  }
  throw new Error(`no saved answer for a request with the tools ${[...tools].join(", ") || "(none)"}`);
}

function* framesOf(body, { name, answer }, bytes) {
  const frame = (type, rest) => `event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`;
  const usage = { input_tokens: Math.round(bytes / 4), output_tokens: 0, cache_read_input_tokens: 0 };
  yield frame("message_start", { message: { id: "msg_fake", type: "message", role: "assistant", model: body.model, content: [], usage } });
  yield frame("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } });
  yield frame("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "A saved answer." } });
  yield frame("content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "c2F2ZWQ=" } });
  yield frame("content_block_stop", { index: 0 });
  yield frame("content_block_start", { index: 1, content_block: { type: "tool_use", id: `toolu_${body.messages.length}`, name, input: {} } });
  const text = JSON.stringify({ candidate_json: JSON.stringify(answer) });
  for (let at = 0; at < text.length; at += PIECE_OF_ANSWER) {
    yield frame("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: text.slice(at, at + PIECE_OF_ANSWER) } });
  }
  yield frame("content_block_stop", { index: 1 });
  yield frame("message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: Math.round(text.length / 4) } });
  yield frame("message_stop", {});
}

/**
 * `record`: the file for the requests. `refuseOnce`: `{ page, message }`: the first call for that page is answered with
 * an error that says `message`. `calls` has one entry for each request: its path, its status and the key it carried.
 */
export async function startProvider({ replay, record, refuseOnce }) {
  const saved = (file) => JSON.parse(readFileSync(path.join(replay, file), "utf8"));
  const file = openSync(record, "a", 0o600);
  const calls = [];
  let refused = false;
  const server = createServer(async (request, response) => {
    const call = { path: request.url, status: 0, key: request.headers["x-api-key"] ?? request.headers.authorization?.replace(/^Bearer /, "") };
    calls.push(call);
    const answer = (status, type, content) => {
      call.status = status;
      response.writeHead(status, { "content-type": type }).end(content);
    };
    const error = (status, type, message) => answer(status, "application/json", JSON.stringify({ type: "error", error: { type, message } }));
    try {
      const parts = [];
      for await (const part of request) parts.push(part);
      const raw = Buffer.concat(parts);
      const head = `\n>>> ${request.method} ${request.url}\n${request.rawHeaders.map((text, i) => text + (i % 2 ? "\n" : ": ")).join("")}\n`;
      writeSync(file, Buffer.concat([Buffer.from(head), raw]));
      if (request.method !== "POST" || request.url !== "/anthropic/v1/messages") return error(404, "not_found_error", "no such address");
      if (!call.key) return error(401, "authentication_error", "no key");
      const body = JSON.parse(raw.toString("utf8"));
      const next = answerFor(body, saved);
      if (refuseOnce && !refused && next.page === refuseOnce.page) {
        refused = true;
        return error(400, "invalid_request_error", refuseOnce.message);
      }
      return answer(200, "text/event-stream", [...framesOf(body, next, raw.length)].join(""));
    } catch (problem) {
      return error(500, "api_error", `the fake provider: ${problem.message}`);
    }
  });
  await new Promise((ready, failed) => server.once("error", failed).listen(0, "127.0.0.1", ready));
  return {
    port: server.address().port,
    calls,
    close: () =>
      new Promise((closed) => {
        server.close(() => (closeSync(file), closed()));
        server.closeAllConnections();
      }),
  };
}
