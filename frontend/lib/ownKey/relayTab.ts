/**
 * The browser's side of the relay. Our server sends a finished request body to this tab; the tab adds the person's key, calls the provider
 * itself and sends the answer back. The key goes to the provider only. Our server gets whole frames that this file understood, or a status
 * and an error type from a fixed list: never a header, an address or a word of the provider's error text.
 * This file and pairs.ts also run in Node as they are, so that a test can put them against real servers: they import nothing from outside this folder.
 */
// @ts-expect-error TS5097: Node finds the file only by its full name, and the site's tsconfig does not allow the ending. The types are still checked.
import { PAIRS, usableKey, type Pair, type PairId } from "./pairs.ts";

/** "closed": the socket is lost and opens again by itself. "refused": the server does not want this tab, and nothing more is tried. */
export type RelayState = "connecting" | "open" | "closed" | "refused";

const EVENTS = new Set(["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop", "ping"]);
/** The provider's error types that may be passed on, each with the status it has when it comes inside a 200 stream. */
const ERRORS: Record<string, number> = {
  authentication_error: 401, permission_error: 403, rate_limit_error: 429, billing_error: 402,
  overloaded_error: 529, api_error: 500, invalid_request_error: 400, not_found_error: 404,
};
const MAX_BODY = 8 * 1024 * 1024; // the same limit as on the API's side of the relay
const MAX_FRAME = 300_000; // characters: under 1 MB on the socket in any script, which is all that our API takes
const AT_ONCE = 6;
const A_DAY = 24 * 60 * 60 * 1000;
const CALLS_A_DAY = 1500;

// A brake against faults of our own, kept for as long as the page lives. It counts the calls of all sockets of this tab.
let atWork = 0;
let started: number[] = [];

const parse = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** For the page's callbacks and the socket: a fault there must not end the relay. */
const quietly = (call: () => void) => {
  try {
    call();
  } catch {}
};

/** The body as it goes out, made again from what was checked, or null when it is not one streamed request to this model. */
function readRequest(body: unknown, model: string): string | null {
  const request = typeof body === "string" ? parse(body) : null;
  if (request?.model !== model || request.stream !== true || !Array.isArray(request.messages)) return null;
  try {
    return JSON.stringify(request);
  } catch {
    return null; // lists in lists, too deep to write down
  }
}

/** The only place where a key goes into a request. */
export function ask(pair: Pair, key: string, body: string, signal: AbortSignal, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(pair.url, {
    method: "POST",
    headers: { "content-type": "application/json", ...pair.auth(key) },
    body,
    signal,
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  });
}

/** The first 64 KB or so of an answer that is not a stream, or what came of it before it broke off. */
export async function readText(res: Response): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  try {
    const reader = res.body?.getReader();
    while (reader && text.length < 65_536) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {}
  return text;
}

/** What a refusal comes to: a status and a type from the list. The text is read for its type and for words about money, and goes no further. */
export function refusal(text: string, status?: number): [status: number, type: string] {
  const type = parse(text)?.error?.type;
  // A plan at its limit speaks of buying credits too, but it is a limit: it ends by itself.
  if (/insufficient|credit|balance(?!r)/i.test(text) && !/usage limit/i.test(text)) return [402, "billing_error"];
  const known = typeof type === "string" && Object.hasOwn(ERRORS, type);
  if (status === undefined) return known ? [ERRORS[type], type] : [502, "api_error"];
  const sent = status >= 400 && status < 600 ? status : 502;
  return [sent, known ? type : `http_${sent}`];
}

/** The frames of an SSE stream, each as its event and its data. Comments and other fields are left out. */
async function* frames(body: ReadableStream<Uint8Array>): AsyncGenerator<[event: string, data: string] | null> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  for (let held = ""; ; ) {
    const { value, done } = await reader.read();
    if (done) return; // what is held now is not a whole frame
    held += decoder.decode(value, { stream: true });
    for (let end; (end = /\r?\n\r?\n/.exec(held)); held = held.slice(end.index + end[0].length)) {
      const lines = held.slice(0, end.index).split(/\r?\n/);
      const field = (name: string) => lines.filter((l) => l.startsWith(name)).map((l) => l.slice(name.length).replace(/^ /, ""));
      yield [field("event:").pop() ?? "", field("data:").join("\n")];
    }
    if (held.length > MAX_FRAME) yield null;
  }
}

/**
 * Says whether a text holds the key, or enough of it: its last 8 characters, or one of the pieces of 16 that the key falls into, counted
 * from its end. Each is looked for as it is, in base64 and base64url at the three offsets, and in hex, after JSON and percent escapes are undone.
 *
 * The pieces lie at fixed places and count only as a whole, on purpose. A server that can make the model say what it likes sees which
 * answers are stopped. If any 8 characters in a row counted, it could go from the public start of a key to its end, one letter at a time.
 */
function lookout(key: string): (text: string) => boolean {
  const pieces = [key.slice(-8)];
  for (let end = key.length; end >= 16; end -= 16) pieces.push(key.slice(end - 16, end));
  const plain: string[] = [];
  const hex: string[] = [];
  for (const piece of pieces) {
    plain.push(piece);
    hex.push(Array.from(piece, (c) => c.charCodeAt(0).toString(16)).join(""));
    for (const before of [0, 1, 2]) {
      // Only the letters that the piece alone decides: not those it shares with what stands before or after it.
      const base64 = btoa("\0".repeat(before) + piece).slice(before && before + 1, Math.floor(((before + piece.length) * 4) / 3));
      plain.push(base64, base64.replace(/\+/g, "-").replace(/\//g, "_"));
    }
  }
  const letter = (_: string, code: string) => String.fromCharCode(parseInt(code, 16));
  return (text) => {
    // A run of backslashes becomes one first: a search for \\+u would read a long run again from each of its signs, and the page would stand still.
    const bare = text.replace(/\\+/g, "\\").replace(/\\u([\da-f]{4})/gi, letter).replace(/%(?:25)*([\da-f]{2})/gi, letter).replace(/\\/g, "");
    const lower = bare.toLowerCase();
    return plain.some((p) => bare.includes(p)) || hex.some((h) => lower.includes(h));
  };
}

/** The types that a frame names. They stand between two pieces of an answer's text and are not part of it. */
const TYPES = new Set([...EVENTS, "text_delta", "input_json_delta", "thinking_delta", "signature_delta", "text", "thinking", "tool_use"]);
/**
 * A frame waits until this many characters have come after it. A piece of the key is shorter than that in every form above, also with the
 * backslashes of three JSON texts inside each other, so none can begin in a frame that is gone and end in one that is looked at.
 */
const WAIT = 200;

/**
 * Reads the provider's stream and hands on the frames in order. The result is null when the answer is whole, else the refusal to send.
 * Every frame waits for the same number of characters, whatever it says: a wait that depended on the key would tell the server about it.
 */
async function passOn(body: ReadableStream<Uint8Array>, key: string, send: (frame: string) => void): Promise<[number, string] | null> {
  const holdsKey = lookout(key);
  const waiting: { frame: string; end: number }[] = [];
  let tail = "";
  let length = 0;
  for await (const frame of frames(body)) {
    if (!frame) return [502, "api_error"];
    const [event, text] = frame;
    const data = parse(text);
    if (event === "error" || data?.type === "error") return refusal(text);
    if (!EVENTS.has(event)) continue;
    if (data?.type !== event) return [502, "api_error"];
    if (event === "ping") {
      send('event: ping\ndata: {"type":"ping"}\n\n'); // at once, so that our server sees the answer is alive; nothing of the provider's is in it
      continue;
    }
    let said = "";
    const json = JSON.stringify(data, (name, value) => {
      if (typeof value === "string" && !(name === "type" && TYPES.has(value))) said += value;
      return value;
    });
    // In the frame itself, and in the text that runs on from the frames before it.
    if (json.length > MAX_FRAME || holdsKey(json) || holdsKey(tail + said)) return [502, "api_error"];
    tail = (tail + said).slice(-WAIT);
    length += said.length;
    waiting.push({ frame: `event: ${event}\ndata: ${json}\n\n`, end: length });
    const whole = event === "message_stop";
    while (waiting.length && (whole || length - waiting[0].end >= WAIT)) send(waiting.shift()!.frame);
    if (whole) return null;
  }
  return [502, "stream_ended_early"];
}

export function connectRelay({
  url,
  getKey,
  onState,
  onCall,
  pairs = PAIRS,
  fetchImpl = (...request) => fetch(...request),
  WebSocketImpl = WebSocket,
}: {
  url: string;
  /** Asked when the socket opens (is there a key for this pair?) and again at each call. */
  getKey: (pair: PairId) => Promise<string | null>;
  onState: (s: RelayState) => void;
  /** How many calls of this connection went to the provider. */
  onCall?: (n: { calls: number }) => void;
  pairs?: Record<string, Pair>;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
}): { close(): void } {
  let closed = false;
  let tries = 0;
  let calls = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let leave = () => {};
  const tell = (state: RelayState) => quietly(() => onState(state));
  const readKey = async (pair: string) => {
    try {
      return usableKey(await getKey(pair as PairId));
    } catch {
      return null;
    }
  };

  /** One call of the server. `running` holds the calls of its own socket; `say` sends on that socket only. */
  async function call(message: any, running: Map<string, AbortController>, say: (message: object) => void) {
    const { id, pair, body } = message; // nothing else in the message is read
    if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || running.has(id)) return;
    const stop = new AbortController();
    const answer = (t: string, more?: object) => {
      if (!stop.signal.aborted) say({ t, id, ...more });
    };
    const fail = (status: number, type: string) => answer("fail", { status, type });
    answer("ack");
    if (typeof body === "string" && body.length > MAX_BODY) return fail(413, "invalid_request_error");
    const target = typeof pair === "string" && Object.hasOwn(pairs, pair) ? pairs[pair] : null;
    const request = target && readRequest(body, target.model);
    if (!request) return fail(400, "invalid_request_error");
    const now = Date.now();
    started = started.filter((at) => now - at < A_DAY);
    if (atWork >= AT_ONCE || started.length >= CALLS_A_DAY) return fail(429, "tab_limit");
    atWork++;
    started.push(now);
    running.set(id, stop);
    try {
      const key = await readKey(pair);
      if (stop.signal.aborted) return;
      if (!key) return fail(401, "key_missing");
      calls++;
      quietly(() => onCall?.({ calls }));
      const res = await ask(target, key, request, stop.signal, fetchImpl);
      if (!res.ok) return fail(...refusal(await readText(res), res.status));
      if (!res.body || !/^text\/event-stream\b/i.test(res.headers.get("content-type") ?? "")) {
        const text = await readText(res);
        return parse(text)?.error ? fail(...refusal(text)) : fail(502, "not_a_stream");
      }
      const refused = await passOn(res.body, key, (b) => answer("data", { b }));
      if (refused) fail(...refused);
      else answer("end");
    } catch {
      fail(502, "provider_unreachable"); // never the error's own text: it can quote the header
    } finally {
      stop.abort(); // also lets go of a connection that the provider keeps open
      running.delete(id);
      atWork--;
    }
  }

  function open() {
    tell("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocketImpl(url);
    } catch {
      return again();
    }
    const running = new Map<string, AbortController>();
    const say = (message: object) => {
      if (ws.readyState === 1) quietly(() => ws.send(JSON.stringify(message)));
    };
    const stopAll = () => running.forEach((stop) => stop.abort());
    leave = () => {
      stopAll();
      ws.close();
    };
    ws.onopen = async () => {
      if (closed) return;
      tries = 0;
      tell("open");
      const ready: string[] = [];
      for (const pair of Object.keys(pairs)) if (await readKey(pair)) ready.push(pair);
      say({ t: "hello", pairs: ready });
    };
    ws.onmessage = ({ data }) => {
      // The longest message that can hold a body of MAX_BODY: a letter of 2 bytes can be written as an escape of 6.
      if (closed || typeof data !== "string" || data.length > 3 * MAX_BODY + 1000) return;
      const message = parse(data);
      if (message?.t === "call") void call(message, running, say);
      else if (message?.t === "abort") running.get(message.id)?.abort();
    };
    ws.onclose = ({ code }) => {
      stopAll();
      if (closed) return;
      if (code === 4401 || code === 4403) tell("refused");
      else again();
    };
  }

  function again() {
    tell("closed");
    timer = setTimeout(open, Math.min(1000 * 2 ** tries++, 8000));
  }

  open();
  return {
    /** Ends the socket and every call at work. onState and onCall are not called after it. */
    close() {
      closed = true;
      clearTimeout(timer);
      leave();
    },
  };
}
