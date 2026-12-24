/**
 * Runs on a person's own key. The key stays in their browser: the worker asks our API (the relay), the API asks the person's open
 * tab, the tab asks the provider, and the answer comes back the same way. All that the worker has is a ticket for the run.
 *
 * So an answer can be invented by the person at the other end. It is read here to its end, within limits, and written anew from the
 * parts that we know, before the agent library sees it. Of an error only the type is used, and only one that stands in our list:
 * no word of the provider goes on.
 */
import type { ProviderError } from "./provider-error.js";

export interface Relay {
  /** Which provider and model the person's key is for. */
  pair: string;
  /** Lets the worker use the person's tab for this run. A credential: it goes into one header and nowhere else. */
  ticket: string;
}

/** The model of each pair (frontend/lib/ownKey/pairs.ts). */
const RELAY_PAIRS = new Map([["minimax-flash", "MiniMax-M3.1-Flash-Preview"]]);

/** What is wrong with the `relay` of a request, or undefined. The text quotes nothing of it. */
export function relayProblem(relay: unknown, model: unknown): string | undefined {
  const { pair, ticket, ...more } = (relay ?? {}) as Record<string, unknown>;
  if (typeof ticket !== "string" || !/^relay-v1\|[\x21-\x7e]{1,300}$/.test(ticket) || Object.keys(more).length > 0) return "relay must be a pair and its ticket";
  const itsModel = RELAY_PAIRS.get(pair as string);
  if (!itsModel || model !== itsModel) return "relay.pair is not known, or model is not its model";
  return undefined;
}

/** Where the relay is: RELAY_URL, our API's own address on this machine. Undefined when it is not set or leads anywhere else. */
export function relayAddress(): string | undefined {
  const url = URL.parse(process.env.RELAY_URL ?? "");
  if (url?.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return undefined;
  return `${url.origin}/internal/relay/v1/messages`;
}

// ---------------------------------------------------------------- why a call failed

const OWN_KEY_ERRORS = {
  OWN_KEY_AWAY: "no open browser tab draws with this key",
  OWN_KEY_WRONG: "the provider does not accept the key",
  OWN_KEY_NO_CREDIT: "the key's account has no credit",
  OWN_KEY_LIMIT: "the key is at its limit",
  OWN_KEY_UNAVAILABLE: "the provider was not reached through the browser",
  OWN_KEY_CLOSED: "the relay takes no calls for this run",
  OWN_KEY_BAD_REQUEST: "the request was refused",
  OWN_KEY_BAD_ANSWER: "the answer can't be used",
} as const;
export type OwnKeyCode = keyof typeof OWN_KEY_ERRORS;

const AGAIN = true;
/** What each type of error means for the run, and whether the call is tried again (as for a call on our key: twice). */
const REFUSALS = new Map<string, [OwnKeyCode, typeof AGAIN?]>([
  // from the relay and the tab
  ["relay_tab_gone", ["OWN_KEY_AWAY"]],
  ["relay_tab_lost", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  ["relay_silent", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  ["tab_limit", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  ["key_missing", ["OWN_KEY_AWAY"]],
  ["provider_unreachable", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  ["not_a_stream", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  ["stream_ended_early", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  // from the provider
  ["authentication_error", ["OWN_KEY_WRONG"]],
  ["permission_error", ["OWN_KEY_WRONG"]],
  ["billing_error", ["OWN_KEY_NO_CREDIT"]],
  ["rate_limit_error", ["OWN_KEY_LIMIT", AGAIN]],
  ["overloaded_error", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  ["api_error", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  ["not_found_error", ["OWN_KEY_UNAVAILABLE"]],
  ["invalid_request_error", ["OWN_KEY_BAD_REQUEST"]],
  // from something before the provider, a firewall for example, that names no type
  ["http_401", ["OWN_KEY_UNAVAILABLE"]],
  ["http_402", ["OWN_KEY_NO_CREDIT"]],
  ["http_403", ["OWN_KEY_UNAVAILABLE"]],
  ["http_404", ["OWN_KEY_UNAVAILABLE"]],
  ["http_429", ["OWN_KEY_LIMIT", AGAIN]],
  // found here
  ["relay_closed", ["OWN_KEY_CLOSED"]],
  ["relay_refused", ["OWN_KEY_BAD_REQUEST"]],
  ["relay_unreachable", ["OWN_KEY_UNAVAILABLE", AGAIN]],
  ["unusable_answer", ["OWN_KEY_BAD_ANSWER"]],
]);

function refusalOf(type: string): [string, OwnKeyCode, typeof AGAIN?] {
  const known = REFUSALS.get(type);
  if (known) return [type, ...known];
  if (/^http_5\d\d$/.test(type)) return [type, "OWN_KEY_UNAVAILABLE", AGAIN];
  if (/^http_4\d\d$/.test(type)) return [type, "OWN_KEY_BAD_REQUEST"];
  return ["unknown", "OWN_KEY_UNAVAILABLE"];
}

class Refused extends Error {
  constructor(
    readonly type: string,
    readonly status?: number,
  ) {
    super(type);
  }
}

// ---------------------------------------------------------------- reading an answer

/** Of all that one answer thinks, says and calls: as much as the submit tools take. The longest real one has 121,299 letters. */
export const MAX_LETTERS = 400_000;
/** Real answers have one or two. */
const MAX_BLOCKS = 100;
/** Both under the relay's own limits (backend/app/relay.py): what ends there is tried again, and the person pays again. */
const MAX_LINES = 3 * 120_000; // a frame has three
const MAX_BYTES = 15 * 1024 * 1024;

const DELTAS = { text_delta: "text", thinking_delta: "thinking", signature_delta: "signature", input_json_delta: "partial_json" } as const;
/** With any other, the library puts it into an error text, and may ask again because of a word in it. */
const STOPS: unknown[] = [undefined, null, "end_turn", "max_tokens", "tool_use", "stop_sequence", "pause_turn"];

interface Block {
  start: { type: string; id?: string; name?: string; data?: string };
  deltas: Partial<Record<keyof typeof DELTAS, string>>;
}
interface Answer {
  usage: Record<string, number>;
  blocks: Block[];
  stop?: unknown;
}

const frame = (type: string, rest: object = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`;

/** An answer as one body, each text in one piece: the library reads a tool's arguments again from the start at every piece. */
function written({ usage, blocks, stop }: Answer): string {
  const frames = blocks.flatMap(({ start, deltas }, index) => [
    frame("content_block_start", { index, content_block: start }),
    ...Object.entries(deltas).map(([type, text]) => frame("content_block_delta", { index, delta: { type, [DELTAS[type as keyof typeof DELTAS]]: text } })),
    frame("content_block_stop", { index }),
  ]);
  return [frame("message_start", { message: { usage } }), ...frames, frame("message_delta", { delta: { stop_reason: stop } }), frame("message_stop")].join("");
}

/** What stands behind each "data:" of a body. The relay writes one line for each frame. */
async function* framesOf(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<any> {
  const reader = body.getReader();
  const hangUp = () => void reader.cancel().catch(() => {}); // so the tab stops too
  // fetch() has the signal as well, but forgets it at the first garbage collection after the answer began.
  signal?.addEventListener("abort", hangUp);
  const decoder = new TextDecoder();
  let rest = "";
  let bytes = 0;
  let count = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read().catch(() => {
        throw new Refused("relay_unreachable");
      });
      if (done) return;
      const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
      rest = lines.pop()!;
      bytes += value.length;
      count += lines.length;
      if (bytes > MAX_BYTES || count > MAX_LINES) throw new Refused("unusable_answer");
      for (const line of lines) if (line.startsWith("data:")) yield JSON.parse(line.slice(5));
    }
  } finally {
    signal?.removeEventListener("abort", hangUp);
    hangUp();
  }
}

/** Reads to the end of an answer into `answer`, which holds what came until then when this throws. */
async function read(body: ReadableStream<Uint8Array>, answer: Answer, most: { input: number; output: number }, signal?: AbortSignal): Promise<void> {
  let letters = 0;
  const text = (value: unknown): string => {
    if (typeof value !== "string") throw new Refused("unusable_answer");
    letters += value.length;
    if (letters > MAX_LETTERS) throw new Refused("unusable_answer");
    return value;
  };
  const count = (usage: any) => {
    for (const field of ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"]) {
      const tokens = usage?.[field] ?? undefined;
      if (tokens === undefined) continue;
      if (!Number.isInteger(tokens) || tokens < 0 || tokens > (field === "output_tokens" ? most.output : most.input)) throw new Refused("unusable_answer");
      answer.usage[field] = tokens;
    }
  };
  /** The blocks that are open; undefined is one of a type that we don't know. As in the library, a number is free when its block has ended. */
  const blocks = new Map<unknown, Block | undefined>();
  /** All numbers until now: a piece that comes too late for its block is left out, one of a block that never was is refused. */
  const known = new Set<unknown>();
  for await (const data of framesOf(body, signal)) {
    switch (data.type) {
      case "message_start":
        count(data.message.usage);
        break;
      case "content_block_start": {
        const { type, id, name, data: hidden } = data.content_block;
        if (!Number.isInteger(data.index) || blocks.has(data.index)) throw new Refused("unusable_answer");
        blocks.set(data.index, undefined);
        known.add(data.index);
        const block: Block = { start: { type }, deltas: {} };
        if (type === "tool_use") Object.assign(block.start, { id: text(id), name: text(name) });
        else if (type === "redacted_thinking") block.start.data = text(hidden);
        else if (type !== "text" && type !== "thinking") break;
        if (answer.blocks.push(block) > MAX_BLOCKS) throw new Refused("unusable_answer");
        blocks.set(data.index, block);
        break;
      }
      case "content_block_delta": {
        const type = data.delta.type as keyof typeof DELTAS;
        if (!known.has(data.index)) throw new Refused("unusable_answer");
        const block = blocks.get(data.index);
        if (block && Object.hasOwn(DELTAS, type)) block.deltas[type] = (block.deltas[type] ?? "") + text(data.delta[DELTAS[type]]);
        break;
      }
      case "content_block_stop":
        if (!Number.isInteger(data.index)) throw new Refused("unusable_answer");
        blocks.delete(data.index);
        break;
      case "message_delta":
        count(data.usage);
        if (!STOPS.includes(data.delta.stop_reason)) throw new Refused("unusable_answer");
        answer.stop = data.delta.stop_reason ?? answer.stop; // a later one can hold the usage only
        break;
      case "message_stop":
        return;
      case "error":
        throw new Refused(String(data.error.type), data.status);
    }
  }
  throw new Refused("stream_ended_early");
}

// ---------------------------------------------------------------- asking

/**
 * The way to the relay for one run. `messages` is the part of the provider's client that the agent library uses: with it, the library
 * makes no request and looks for no key itself. Throws when anything is missing or wrong, before anything is sent.
 */
export function relayClient(relay: Relay, model: string) {
  const problem = relayProblem(relay, model);
  if (problem) throw new Error(problem);
  const address = relayAddress();
  if (!address) throw new Error("RELAY_URL is not set to an address on this machine");
  let refused = new Refused("unusable_answer");

  const ask = async (request: { max_tokens: number }, signal?: AbortSignal): Promise<Response> => {
    const body = JSON.stringify(request);
    const answer: Answer = { usage: {}, blocks: [] };
    try {
      // When an answer was accepted, the goal stops the session in the next turn of the timers; the library has begun one more call by then.
      await new Promise((ready) => setTimeout(ready, 0));
      signal?.throwIfAborted();
      const response = await fetch(address, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream", "x-api-key": relay.ticket },
        body,
        signal,
        redirect: "error",
      }).catch(() => {
        throw new Refused("relay_unreachable");
      });
      if (response.status !== 200) {
        response.body?.cancel().catch(() => {});
        throw new Refused(response.status === 404 ? "relay_closed" : response.status < 500 ? "relay_refused" : "relay_unreachable", response.status);
      }
      await read(response.body!, answer, { input: Buffer.byteLength(body), output: 1.1 * request.max_tokens }, signal);
      return new Response(written(answer));
    } catch (error) {
      signal?.throwIfAborted();
      refused = error instanceof Refused ? error : new Refused("unusable_answer"); // no JSON, or not in the shape of an answer
      const [, , again] = refusalOf(refused.type);
      // The library decides by certain words whether it asks again. What the call cost until here still counts.
      return new Response(frame("message_start", { message: { usage: answer.usage } }) + frame("error", { error: again ? "please retry your request" : "refused" }));
    }
  };

  return {
    messages: { create: (request: { max_tokens: number }, options?: { signal?: AbortSignal }) => ({ asResponse: () => ask(request, options?.signal) }) },
    /** Why the last call failed. */
    refusal(): ProviderError {
      const [type, code] = refusalOf(refused.type);
      return { code, type, ...(Number.isInteger(refused.status) ? { http_status: refused.status } : {}), message: OWN_KEY_ERRORS[code] };
    },
  };
}
export type RelayClient = ReturnType<typeof relayClient>;
