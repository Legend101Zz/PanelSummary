/**
 * The browser's side of the relay. Our server sends a finished request body to this tab; the tab adds the person's key, calls the provider
 * itself and sends the answer back. The key goes to the provider only. Our server gets whole frames that this file understood, or a status
 * and an error type from a fixed list: never a header, an address or a word of the provider's error text.
 *
 * The messages on the socket, each a JSON text:
 *
 *   from the server              when                                      what the tab does
 *   {t:"call", id, pair}         the worker wants an answer of the model   says ack or fail, within 4 seconds: is the pair known, is a place free,
 *                                                                          is there a key
 *   {t:"body", id, body}         after the ack, within 2 minutes           checks the body, reads the key, calls the provider
 *   {t:"abort", id}              any time after the call; also in answer   stops, and says nothing more about this id
 *                                to an ack that came too late
 *   {t:"run", run}               a run begins or ends                      tells the page; run is null or {edition_id, book_id}, each 24 hex letters.
 *                                                                          Any other run is ignored
 *
 *   from the tab                 when
 *   {t:"hello", person, pairs}   once for each socket, when it is open: the id of the account that this page was loaded for, and the pairs that
 *                                have a key in this browser. No call comes before it
 *   {t:"ack", id}                the call can be made: send the body now. The server waits 5 seconds or a little more for it. After that it asks
 *                                another tab, and sends no abort, so that a tab that was asleep still says ack or fail: until then it gets no call
 *   {t:"data", id, b}            at each frame of the provider: b is a whole SSE frame, the one that came 100 frames ago or, until then, a ping.
 *                                When the answer is whole, the last 100 follow at once
 *   {t:"end", id}                the answer is whole
 *   {t:"fail", id, status, type} the call is over, before the ack or at any time after it
 *
 * An id is 1 to 64 letters, digits, "_" or "-". A body is the request as a text, 8 MB at most. A call ends with end or fail, or with nothing
 * more after an abort, after 2 minutes without a body, and when the socket is lost. The tab ignores what is not in this table, a call with an
 * id that is at work, and a body that no call waits for. One message of the tab stays under 1 MB.
 *
 *   status and type of a fail
 *   before the ack               400 invalid_request_error (the pair), 429 tab_limit, 401 key_missing
 *   after it, no request made    413 or 400 invalid_request_error (the body), 401 key_missing (it is gone meanwhile)
 *   the provider refuses         its own status with one of the types in ERRORS, or http_ and the status when it names none of them; inside a
 *                                200 the status that stands in ERRORS; 402 billing_error when its text speaks of no credit
 *   its answer can't be used     502 with provider_unreachable, not_a_stream, stream_ended_early, or api_error (it held the key, a frame that is
 *                                too long or not JSON, or an unknown error)
 *
 * The server ends the socket for good with the code 4401 or 4403, once it has accepted it: a refusal before that reaches a browser as 1006. After
 * any other code the tab comes back in 1 to 8 seconds. 4401 is also the answer to a hello that names another person than the socket's cookie does:
 * somebody else signed in in this browser meanwhile, and their calls must not go out with this page's key.
 *
 * This file and pairs.ts also run in Node as they are, so that a test can put them against real servers: they import nothing from outside this folder.
 */
// @ts-expect-error TS5097: Node finds the file only by its full name, and the site's tsconfig does not allow the ending. The types are still checked.
import { PAIRS, forget, usableKey, type Pair, type PairId } from "./pairs.ts";

/** "closed": the socket is lost and opens again by itself. "refused": the server does not want this tab, and nothing more is tried. */
export type RelayState = "connecting" | "open" | "closed" | "refused";

const EVENTS = new Set(["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop", "ping"]);
/** The provider's error types that may be passed on, each with the status it has when it comes inside a 200 stream. */
const ERRORS: Record<string, number> = {
  authentication_error: 401, permission_error: 403, rate_limit_error: 429, billing_error: 402,
  overloaded_error: 529, api_error: 500, invalid_request_error: 400, not_found_error: 404,
};
/** The fields that a request of our worker has. With any other the tab makes no request: a server could ask the provider for things that nobody here knows of. */
const FIELDS = new Set(["model", "max_tokens", "stream", "system", "messages", "tools", "thinking", "output_config"]);
const MAX_BODY = 8 * 1024 * 1024; // the same limit as on the API's side of the relay
const MAX_FRAME = 300_000; // characters: under 1 MB on the socket in any script, which is all that our API takes
const AT_ONCE = 6;
const A_DAY = 24 * 60 * 60 * 1000;
const CALLS_A_DAY = 1500;
// Milliseconds.
const KEY_WITHIN = 4000; // our server waits 5 seconds for the ack
const BODY_WITHIN = 2 * 60 * 1000;
const OPEN_WITHIN = 10_000;
const STEADY_AFTER = 5000;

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
  if (!Object.keys(request).every((field) => FIELDS.has(field))) return null;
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

/** Words for an account with no money in it. "Insufficient" alone is not one: capacity and permissions can be insufficient too. */
const NO_CREDIT = /credit|balance(?!r)|insufficient.{0,20}(quota|fund)|(quota|fund).{0,20}insufficient/i;

/** What a refusal comes to: a status and a type from the list. The text is read for its type and for words about money, and goes no further. */
export function refusal(text: string, status?: number): [status: number, type: string] {
  const type = parse(text)?.error?.type;
  // A plan at its limit speaks of buying credits too, but it is a limit: it ends by itself.
  const noCredit = type !== "overloaded_error" && NO_CREDIT.test(text) && !/usage limit/i.test(text);
  forget(); // a refusal can quote the key
  if (noCredit) return [402, "billing_error"];
  const known = typeof type === "string" && Object.hasOwn(ERRORS, type);
  if (status === undefined) return known ? [ERRORS[type], type] : [502, "api_error"];
  const sent = status >= 400 && status < 600 ? status : 502;
  return [sent, known ? type : `http_${sent}`];
}

/** The frames of an SSE stream, each as its event and its data; null for one that is too long. Comments and other fields are left out. */
async function* frames(body: ReadableStream<Uint8Array>): AsyncGenerator<[event: string, data: string] | null> {
  const read = (frame: string): [event: string, data: string] => {
    const lines = frame.split(/\r?\n/);
    const field = (name: string) => lines.filter((l) => l.startsWith(name)).map((l) => l.slice(name.length).replace(/^ /, ""));
    const parts: [string, string] = [field("event:").pop() ?? "", field("data:").join("\n")];
    forget();
    return parts;
  };
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let held = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    held += decoder.decode(value, { stream: true });
    for (let end; (end = /\r?\n\r?\n/.exec(held)); held = held.slice(end.index + end[0].length)) yield read(held.slice(0, end.index));
    if (held.length > MAX_FRAME) yield null;
  }
  const last = read(held);
  if (parse(last[1])) yield last; // whole but for its blank line: it counts. Half a frame does not.
}

/** So many rounds of escapes are undone. Our side undoes two (see passOn), and no saved answer needs more than one. */
const ROUNDS = 4;
/** Of many backslashes only the last belongs to an escape. The look leaves out the others. */
const ESCAPE = /\\u([\da-f]{4})|%(?:25)*([\da-f]{2})/gi;
/**
 * A text with its JSON and percent escapes undone, again and again until none is left: the signs of an escape can be escapes themselves, of
 * either form. Null when even the last round finds some: nobody has seen then what the text says.
 */
function undone(text: string): string | null {
  for (let round = 1; text.search(ESCAPE) >= 0; round++) {
    if (round === ROUNDS) return null;
    text = text.replace(ESCAPE, (_, json, percent) => String.fromCharCode(parseInt(json ?? percent, 16)));
  }
  return text;
}

/**
 * Says whether a text holds the key, or enough of it: its last 8 characters, or one of the pieces of 16 that the key falls into, counted
 * from its end. Each is looked for as it is, in base64 and base64url at the three offsets, and in hex, after all escapes are undone, and a
 * second time without all signs that no key has inside it: spaces, line ends, quotes. ("=" is one of them: it stands only at a key's end.)
 * A text that is still escaped after the last round counts as one that holds the key.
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
    // Base64 writes 3 characters as 4 letters, so what comes out depends on how many characters stand before the piece: 0, 1 or 2 (then it
    // begins again). Only the letters that the piece alone decides count. For the piece "abcdefgh", with "." for what stands before it:
    //   "abcdefgh" is YWJjZGVmZ2g   the last letter also depends on what follows      looked for: YWJjZGVmZ2
    //  ".abcdefgh" is LmFiY2RlZmdo  the first 2 letters also depend on the "."        looked for: FiY2RlZmdo
    // "..abcdefgh" is Li5hYmNkZWZnaA  the first 3 and the last are shared             looked for: hYmNkZWZna
    for (const before of [0, 1, 2]) {
      const base64 = btoa("\0".repeat(before) + piece).slice(before && before + 1, Math.floor(((before + piece.length) * 4) / 3));
      plain.push(base64, base64.replaceAll("+", "-").replaceAll("/", "_"));
    }
  }
  let clean: string | undefined;
  return (text) => {
    if (text === clean) return false; // most frames have one text, and then all their runs are the same
    const read = undone(text);
    // In the second one \n, \b and the like go as a whole: they are signs that were written as JSON once too often.
    const found =
      read === null ||
      [read.replace(/\\/g, ""), read.replace(/\\[bfnrt]?|[^\\\w.~+/-]+/g, "")].some((bare) => {
        const lower = bare.toLowerCase();
        return plain.some((p) => bare.includes(p)) || hex.some((h) => lower.includes(h));
      });
    forget();
    if (!found) clean = text;
    return found;
  };
}

/** The types that a frame names. They stand between two pieces of an answer's text and are not part of it. */
const TYPES = new Set([...EVENTS, "text_delta", "input_json_delta", "thinking_delta", "signature_delta", "text", "thinking", "tool_use"]);
/**
 * How many signs of a run are kept. The longest form of a letter that our side undoes (see passOn) has 36: \u0061, with each of these 6 signs
 * as an escape of 6 signs itself. The last 8 letters of the key take 288 of them then, and a piece of 16 takes 576.
 */
const RUN = 600;
/** More runs than any real answer has. The number is bounded so that a stream can't fill this tab's memory. */
const MAX_RUNS = 1000;
/**
 * So many frames wait. A key in pieces is found with its first whole piece of 16, after 31 of its letters at the latest: with one or more in
 * each frame, the first is still here then. If they lie further apart, (length of the key mod 16) + 15 letters at the most are out by then.
 */
const WAITING = 100;
const PING = 'event: ping\ndata: {"type":"ping"}\n\n';

/**
 * Reads the provider's stream and hands on the frames in order. The result is null when the answer is whole, else the refusal to send.
 *
 * A key can come in pieces, a few letters in each frame, with other text between them. So every text of a frame is put behind three others:
 * all the texts before it, those in the same field of the same block, and those in the same position of their frame. A text of a delta also
 * goes behind those of the same type in the same block. That is what our worker puts together (packages/agent-runtime/src/relay.ts), and it
 * drops the rest: nothing that it drops may stand between two pieces here. Who changes one of the two must look at the other.
 *
 * What stands in a tool's arguments is read as JSON twice behind the worker: by the library that runs the agent, and its candidate_json once
 * more by parseCandidate in apps/agent-worker/src/goals/common.ts. Each reading undoes one round of escapes. Here all are undone (`undone`), and
 * percent escapes too, which our side leaves as they are. Who adds a third reading there, or one that undoes another form, must look here:
 * at ROUNDS, and at RUN, which holds two rounds.
 *
 * The key is looked for in each of these runs, and in the frame as a whole. This is against a provider that repeats the key carelessly. One
 * that sets out to hide it can still do it: with a "-" after every letter, for example. Not found either: any letters or digits between the
 * pieces in the same text (a "<br>", line numbers, the frames of another service), and single letters that are sent twice.
 *
 * Each frame of the provider makes one message, whatever it says: a ping of our own while the first ones wait, then the oldest frame. If
 * that depended on the text, a server could learn about the key from it.
 */
async function passOn(body: ReadableStream<Uint8Array>, key: string, send: (frame: string) => void): Promise<[number, string] | null> {
  const holdsKey = lookout(key);
  const runs = new Map<string, string>();
  const waiting: string[] = [];
  for await (const frame of frames(body)) {
    if (!frame) return [502, "api_error"];
    const [event, text] = frame;
    const data = parse(text);
    if (event === "error" || data?.type === "error") return refusal(text);
    if (!EVENTS.has(event)) {
      send(PING); // a comment or an unknown event: our server sees that the answer goes on
      continue;
    }
    if (data?.type !== event) return [502, "api_error"];
    if (event === "ping") {
      send(PING); // nothing of the provider's is in it
      continue;
    }
    let found = false;
    let position = 0;
    const json = JSON.stringify(data, function (this: unknown, field, value) {
      if (typeof value !== "string" || (field === "type" && TYPES.has(value))) return value;
      // The first sign of each name says of which kind the place is, so that no index can be made up to give a text the place of another one.
      const places = ["all", `.${data.index}/${field}`, `#${position++}`];
      if (this === data.delta) places.push(JSON.stringify([event, `${JSON.stringify(data.index)}`, `${data.delta.type}`, field]));
      for (const place of places) {
        const run = (runs.get(place) ?? "") + value;
        if (holdsKey(run)) found = true;
        runs.set(place, run.slice(-RUN));
      }
      return value;
    });
    if (found || holdsKey(json) || json.length > MAX_FRAME || runs.size > MAX_RUNS) return [502, "api_error"];
    waiting.push(`event: ${event}\ndata: ${json}\n\n`);
    if (event === "message_stop") {
      waiting.forEach(send);
      return null;
    }
    send(waiting.length > WAITING ? waiting.shift()! : PING);
  }
  return [502, "stream_ended_early"];
}

/** A call at work: how to stop it, and who takes its body. */
interface Call {
  stop: AbortController;
  take(body: unknown): void;
}

export function connectRelay({
  url,
  person,
  getKey,
  onState,
  onCall,
  onRun,
  pairs = PAIRS,
  fetchImpl = (...request) => fetch(...request),
  WebSocketImpl = WebSocket,
}: {
  url: string;
  /** The id of the account that this page was loaded for: from the page itself, and never asked for again when the socket opens. */
  person: string;
  /** Asked whether there is a key when the socket opens and when a call comes, and for the key itself when the request is made. */
  getKey: (pair: PairId) => Promise<string | null>;
  onState: (s: RelayState) => void;
  /** How many calls of this connection went to the provider. */
  onCall?: (n: { calls: number }) => void;
  /** The run that our server draws through this tab now, or null when there is none. */
  onRun?: (run: { edition_id: string; book_id: string } | null) => void;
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
  /** The key, or null: there is none, it can't be read, reading it takes too long, or the call has ended meanwhile. */
  const readKey = (pair: string, ended?: AbortSignal) =>
    new Promise<string | null>((resolve) => {
      const late = setTimeout(resolve, KEY_WITHIN, null);
      const settle = (key: string | null) => {
        clearTimeout(late);
        resolve(key);
      };
      ended?.addEventListener("abort", () => settle(null));
      Promise.resolve(pair as PairId).then(getKey).then(usableKey).then(settle, () => settle(null));
    });

  /** One call of the server, from its first message to its end. `running` holds the calls of its own socket; `say` sends on that socket only. */
  async function call(message: any, running: Map<string, Call>, say: (message: object) => void) {
    const { id, pair } = message; // nothing else in the message is read
    if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || running.has(id)) return;
    const stop = new AbortController();
    const answer = (t: string, more?: object) => {
      if (!stop.signal.aborted) say({ t, id, ...more });
    };
    const fail = (status: number, type: string) => answer("fail", { status, type });
    const target = typeof pair === "string" && Object.hasOwn(pairs, pair) ? pairs[pair] : null;
    if (!target) return fail(400, "invalid_request_error");
    const now = Date.now();
    started = started.filter((at) => now - at < A_DAY);
    if (atWork >= AT_ONCE || started.length >= CALLS_A_DAY) return fail(429, "tab_limit");
    atWork++;
    started.push(now);
    const work: Call = { stop, take() {} };
    running.set(id, work);
    try {
      // Only whether there is one: the key is not kept while the body is on its way.
      if (!(await readKey(pair, stop.signal))) return fail(401, "key_missing");
      if (stop.signal.aborted) return;
      const late = setTimeout(() => stop.abort(), BODY_WITHIN);
      const body = await new Promise<unknown>((resolve) => {
        work.take = resolve;
        stop.signal.addEventListener("abort", resolve);
        answer("ack");
      });
      clearTimeout(late);
      if (stop.signal.aborted) return;
      if (typeof body === "string" && body.length > MAX_BODY) return fail(413, "invalid_request_error");
      const request = readRequest(body, target.model);
      if (!request) return fail(400, "invalid_request_error");
      const key = await readKey(pair, stop.signal);
      if (stop.signal.aborted) return;
      if (!key) return fail(401, "key_missing");
      calls++;
      quietly(() => onCall?.({ calls }));
      const res = await ask(target, key, request, stop.signal, fetchImpl);
      if (!res.ok) return fail(...refusal(await readText(res), res.status));
      const isStream = /^text\/event-stream\b/i.test(res.headers.get("content-type") ?? "");
      forget(); // a header can quote the key too
      if (!res.body || !isStream) {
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

  /** The run in a message of our server, made again from its two ids; undefined when it is not one. */
  function readRun(run: any): { edition_id: string; book_id: string } | null | undefined {
    if (run === null) return null;
    const isId = (id: unknown) => typeof id === "string" && /^[\da-f]{24}$/i.test(id);
    return isId(run?.edition_id) && isId(run.book_id) ? { edition_id: run.edition_id, book_id: run.book_id } : undefined;
  }

  function open() {
    tell("connecting");
    if (closed) return; // by the page, in its onState
    let ws: WebSocket;
    try {
      ws = new WebSocketImpl(url);
    } catch {
      return again();
    }
    const running = new Map<string, Call>();
    const say = (message: object) => {
      if (ws.readyState === 1) quietly(() => ws.send(JSON.stringify(message)));
    };
    const stopAll = () => running.forEach((work) => work.stop.abort());
    leave = () => {
      stopAll();
      ws.close();
    };
    let lost = false;
    const lose = (code?: number) => {
      if (lost) return;
      lost = true;
      clearTimeout(timer);
      stopAll();
      if (closed) return;
      if (code === 4401 || code === 4403) tell("refused");
      else again();
    };
    timer = setTimeout(() => {
      ws.close();
      lose(); // now, and not when the browser reports the end
    }, OPEN_WITHIN);
    ws.onclose = ({ code }) => lose(code);
    ws.onopen = async () => {
      if (closed || lost) return;
      clearTimeout(timer);
      // A server that takes the socket and closes it at once does not get a new one every second.
      timer = setTimeout(() => (tries = 0), STEADY_AFTER);
      tell("open");
      const ready: string[] = [];
      for (const pair of Object.keys(pairs)) if (await readKey(pair)) ready.push(pair);
      say({ t: "hello", person, pairs: ready });
    };
    ws.onmessage = ({ data }) => {
      // The longest message that can hold a body of MAX_BODY: a letter of 2 bytes can be written as an escape of 6.
      if (closed || typeof data !== "string" || data.length > 3 * MAX_BODY + 1000) return;
      const message = parse(data);
      if (message?.t === "call") void call(message, running, say);
      else if (message?.t === "body") running.get(message.id)?.take(message.body);
      else if (message?.t === "abort") running.get(message.id)?.stop.abort();
      else if (message?.t === "run") {
        const run = readRun(message.run);
        if (run !== undefined) quietly(() => onRun?.(run));
      }
    };
  }

  function again() {
    tell("closed");
    if (!closed) timer = setTimeout(open, Math.min(1000 * 2 ** tries++, 8000));
  }

  open();
  return {
    /** Ends the socket and every call at work. onState, onCall and onRun are not called after it, also when it is called in one of them. */
    close() {
      closed = true;
      clearTimeout(timer);
      leave();
    },
  };
}
