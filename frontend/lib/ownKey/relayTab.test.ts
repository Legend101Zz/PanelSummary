import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAIRS, type Pair } from "./pairs";
import type { RelayState } from "./relayTab";

// Not a real key, and with no "sk-" in front, so that no scrubber could hide a leak.
const KEY = "mmfake-Q7xK2vN9bT4mW8zR1cY6hD3pL5gJ0sF7uE2aZ9kXw3";
const TAIL = KEY.slice(-8);
const PAIR = "minimax-flash";
const PERSON = "a1b2c3d4e5f6a1b2c3d4e5f6";
const URL_MM = "https://api.minimax.io/anthropic/v1/messages";
const MODEL = "MiniMax-M3.1-Flash-Preview";

/** What the browser itself keeps of the last text that a regular expression matched. Every script of the page can read it. */
const traces = () => ["input", "$_", "lastMatch", "lastParen", "leftContext", "rightContext", ...Array.from({ length: 9 }, (_, i) => `$${i + 1}`)].map((name) => (RegExp as unknown as Record<string, string>)[name]).join("\n");
/** The places where the module called this file while a trace of the key was left. */
let left: string[] = [];
const PARTS = [TAIL, ...[1, 2, 3].map((n) => KEY.slice(KEY.length - 16 * n, KEY.length - 16 * n + 16))];
const look = (where: string) => {
  const text = traces();
  if (PARTS.some((part) => text.includes(part))) left.push(where);
};
/** A text in pieces of n characters. It leaves no trace of its own: Node 22 asks a stream for its first piece before the module has begun. */
const cutUp = (text: string, n: number) => {
  const pieces = text.match(new RegExp(`.{1,${n}}`, "g"))!;
  /^/.test("");
  return pieces;
};

type Sent = { t: string; id?: string; b?: string; status?: number; type?: string; pairs?: string[] };

/** A socket that never leaves this file: the test is the server. */
class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  /** What the server sends when a call is acknowledged. */
  bodies = new Map<string, object>();
  onopen: (() => unknown) | null = null;
  onclose: ((e: { code: number }) => unknown) | null = null;
  onmessage: ((e: { data: unknown }) => unknown) | null = null;
  onerror: (() => unknown) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    look(`send ${text.slice(0, 40)}`);
    if (this.readyState !== 1) throw new Error("not open");
    this.sent.push(text);
    const { t, id } = JSON.parse(text) as Sent;
    const body = t === "ack" && this.bodies.get(id!);
    if (body) queueMicrotask(() => this.say(body));
  }
  close() {
    this.readyState = 2;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  /** One message of the server, exactly as given when it is not an object. */
  raw(data: unknown) {
    this.onmessage?.({ data });
  }
  say(message: object) {
    this.raw(JSON.stringify(message));
  }
  messages(id?: string): Sent[] {
    return this.sent.map((s) => JSON.parse(s) as Sent).filter((m) => id === undefined || m.id === id);
  }
}

/* ---- What a provider can answer ---- */

const bytes = (text: string) => new TextEncoder().encode(text);
const frame = (data: { type: string } & Record<string, unknown>) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const START = frame({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: MODEL, content: [], usage: { input_tokens: 9, output_tokens: 1 } } });
const delta = (text: string) => frame({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const PING = frame({ type: "ping" });
const STOP = frame({ type: "message_stop" });

/** A 200 stream in exactly these chunks. `after` runs when they are read: nothing (it stays open), "close" or an error. */
function stream(chunks: (string | Uint8Array)[], after: "close" | "hang" | Error = "close", headers: Record<string, string> = {}): Response {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      look("the next piece of the stream");
      if (i < chunks.length) {
        const chunk = chunks[i++];
        c.enqueue(typeof chunk === "string" ? bytes(chunk) : chunk);
      } else if (after === "close") c.close();
      else if (after instanceof Error) c.error(after);
      else return new Promise(() => {});
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream", ...headers } });
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const refusalOf = (type: string, message: string) => ({ type: "error", error: { type, message } });

/* ---- A second look for the key, written apart from the one in the module ---- */

const everyByte = (s: string, f: (hex: string) => string) => [...bytes(s)].map((b) => f(b.toString(16).padStart(2, "0"))).join("");
function encoded(part: string): Record<string, string> {
  const b64 = (pad: number) => Buffer.concat([Buffer.alloc(pad, 0x7a), Buffer.from(part)]).toString("base64").replace(/=+$/, "");
  const url = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_");
  return {
    plain: part,
    "JSON-escaped": everyByte(part, (h) => `\\u00${h}`),
    "JSON-escaped twice": everyByte(part, (h) => `\\\\u00${h}`),
    "percent-encoded": everyByte(part, (h) => `%${h}`),
    "percent-encoded in capitals, twice": everyByte(part, (h) => `%25${h.toUpperCase()}`),
    hex: everyByte(part, (h) => h),
    "hex in capitals": everyByte(part, (h) => h.toUpperCase()),
    "base64, offset 0": b64(0),
    "base64, offset 1": b64(1),
    "base64, offset 2": b64(2),
    "base64url, offset 0": url(b64(0)),
    "base64url, offset 1": url(b64(1)),
    "base64url, offset 2": url(b64(2)),
  };
}
/** Everything a frame says as one text, so that a piece cut over two frames is in one piece again. */
const spoken = (sent: Sent[]) =>
  sent
    .filter((m) => m.t === "data")
    .map((m) => /^data: (.*)$/m.exec(m.b!)![1])
    .map((d) => JSON.parse(d) as { delta?: { text?: string; partial_json?: string }; content_block?: { text?: string } })
    .map((d) => d.delta?.text ?? d.delta?.partial_json ?? d.content_block?.text ?? "")
    .join("");
/**
 * The longest run of the key's own characters (or of an encoding of it) in what went over the socket. It looks closer only where
 * four letters of a form begin: a shorter run counts as none, and one walk over a text is enough for all forms.
 */
function longestRun(sent: Sent[]): number {
  const FEWEST = 4;
  const starts = new Map<string, { form: string; at: number; perCharacter: number }[]>();
  for (const [name, form] of Object.entries(encoded(KEY))) {
    const perCharacter = name.startsWith("base64") ? 4 / 3 : form.length / KEY.length;
    for (let at = 0; at + FEWEST <= form.length; at++) {
      const letters = form.slice(at, at + FEWEST);
      starts.set(letters, [...(starts.get(letters) ?? []), { form, at, perCharacter }]);
    }
  }
  let longest = 0;
  for (const text of [sent.map((m) => JSON.stringify(m)).join("\n"), spoken(sent)]) {
    for (let i = 0; i + FEWEST <= text.length; i++) {
      for (const { form, at, perCharacter } of starts.get(text.slice(i, i + FEWEST)) ?? []) {
        let n = FEWEST;
        while (at + n < form.length && text[i + n] === form[at + n]) n++;
        longest = Math.max(longest, Math.floor(n / perCharacter));
      }
    }
  }
  return longest;
}

/* ---- One tab ---- */

type Tab = {
  socket: FakeSocket;
  states: RelayState[];
  counted: unknown[][];
  runs: unknown[][];
  asked: string[];
  requests: { url: string; init: RequestInit }[];
  close(): void;
  /** A call and, once it is acknowledged, its body. `over` changes either message. */
  call(id: string, over?: Record<string, unknown>): void;
  /** Only the first of the two. */
  head(id: string, over?: Record<string, unknown>): void;
  body(id: string, over?: Record<string, unknown>): void;
  finished(id: string): Promise<Sent[]>;
};
let connectRelay: typeof import("./relayTab").connectRelay;
let toTheInternet: ReturnType<typeof vi.fn>;

const BODY = { model: MODEL, max_tokens: 100, stream: true, messages: [{ role: "user", content: "Draw page 7." }] };
const last = (sent: Sent[]) => sent[sent.length - 1];

function tab(answer: (init: RequestInit, n: number) => Response | Promise<Response>, over: Record<string, unknown> = {}): Tab {
  const t = { states: [] as RelayState[], counted: [] as unknown[][], runs: [] as unknown[][], asked: [] as string[], requests: [] as Tab["requests"] };
  /^/.test(""); // what the test itself matched before does not count
  const made = connectRelay({
    url: "wss://panel.test/api/relay",
    person: PERSON,
    getKey: async (pair) => {
      t.asked.push(pair);
      return KEY;
    },
    onState: (s) => (look(`onState ${s}`), t.states.push(s)),
    onCall: (...all: unknown[]) => (look("onCall"), void t.counted.push(all)),
    onRun: (...all: unknown[]) => void t.runs.push(all),
    fetchImpl: (async (url: string, init: RequestInit) => {
      look("fetch");
      t.requests.push({ url, init });
      return answer(init, t.requests.length);
    }) as unknown as typeof fetch,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    ...over,
  });
  const socket = FakeSocket.all[FakeSocket.all.length - 1];
  socket.open();
  return {
    ...t,
    socket,
    close: () => made.close(),
    call: (id, { pair = PAIR, ...more } = {}) => {
      socket.bodies.set(id, { t: "body", id, body: JSON.stringify(BODY), ...more });
      socket.say({ t: "call", id, ...more, pair, body: undefined });
    },
    head: (id, more = {}) => socket.say({ t: "call", id, pair: PAIR, ...more }),
    body: (id, more = {}) => socket.say({ t: "body", id, body: JSON.stringify(BODY), ...more }),
    finished: (id) =>
      vi.waitFor(
        () => {
          const mine = socket.messages(id);
          expect(["end", "fail"]).toContain(last(mine)?.t);
          return mine;
        },
        { interval: 1, timeout: 4000 },
      ),
  };
}
/** The provider's frames in what was sent: without the pings, which are the tab's own. */
const passed = (sent: Sent[]) => sent.filter((m) => m.t === "data" && m.b !== PING).map((m) => m.b!);
const fail = (id: string, status: number, type: string) => ({ t: "fail", id, status, type });
/** Lets everything that can go on by itself go on. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

beforeEach(async () => {
  // Nothing here may reach the internet: the global fetch and WebSocket refuse, and no socket of Node may connect either.
  toTheInternet = vi.fn(() => {
    throw new Error("a test tried to open a connection");
  });
  vi.stubGlobal("fetch", toTheInternet);
  vi.stubGlobal("WebSocket", toTheInternet);
  vi.spyOn(Socket.prototype, "connect").mockImplementation(toTheInternet as never);
  FakeSocket.all = [];
  left = [];
  vi.resetModules(); // the limits live in the module's memory: each test starts with a new module
  ({ connectRelay } = await import("./relayTab"));
});
afterEach(() => {
  vi.useRealTimers();
  // Whatever a test was about: the key is in nothing that went over a socket.
  for (const s of FakeSocket.all) expect(longestRun(s.messages())).toBeLessThan(8);
  expect(left).toEqual([]);
  expect(toTheInternet).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the second look of these tests", () => {
  it("finds the key in each form, and a piece of it", () => {
    for (const [name, form] of Object.entries(encoded(KEY))) expect(longestRun([{ t: "data", b: delta(form) }]), name).toBeGreaterThan(KEY.length - 3);
    expect(longestRun([{ t: "data", b: delta(KEY.slice(0, 20)) }, { t: "data", b: delta(KEY.slice(20)) }])).toBe(KEY.length);
    expect(longestRun([{ t: "data", b: delta("The prince wept.") }])).toBeLessThan(5);
  });
});

describe("the one request that carries the key", () => {
  it("goes to the pair's own address with its own headers, whatever else the server's message holds", async () => {
    const t = tab(() => stream([START, STOP]));
    t.call("1", { url: "https://evil.test/v1", method: "PUT", headers: { "x-copy": "1" }, redirect: "follow", key: "k", auth: "x", provider: "evil" });
    expect(last(await t.finished("1"))).toEqual({ t: "end", id: "1" });
    expect(t.requests).toHaveLength(1);
    const { url, init } = t.requests[0];
    expect(url).toBe(URL_MM);
    const { signal, ...rest } = init;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(rest).toEqual({
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify(BODY),
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
    expect(JSON.stringify(rest.body)).not.toContain(TAIL);
  });

  it("asks for the key at each call and uses the one it gets then", async () => {
    const keys = [KEY, KEY, KEY, KEY, `${KEY}SECOND`]; // one for "hello", then two for each call: is there one, and the one it uses
    const t = tab(() => stream([START, STOP]), { getKey: async () => keys.shift() ?? null });
    await settle();
    for (const id of ["1", "2", "3"]) {
      t.call(id);
      await t.finished(id);
    }
    expect(t.requests.map((r) => (r.init.headers as Record<string, string>).authorization)).toEqual([`Bearer ${KEY}`, `Bearer ${KEY}SECOND`]);
    expect(last(t.socket.messages("3"))).toEqual(fail("3", 401, "key_missing"));
  });

  it("takes spaces and line ends off a key, so that the look for it knows what was sent", async () => {
    const t = tab(() => stream([START, delta(KEY), STOP]), { getKey: async () => `  ${KEY}\n` });
    t.call("1");
    expect(last(await t.finished("1"))).toEqual(fail("1", 502, "api_error"));
    expect((t.requests[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
  });

  it.each([
    ["null", async () => null],
    ["an empty text", async () => ""],
    ["something that can't be a key", async () => "the key of my MiniMax account"],
    ["no text at all", async () => ({ toString: () => KEY }) as unknown as string],
    ["a store that fails", async () => Promise.reject(new Error(`the store failed on ${KEY}`))],
    [
      "a store that throws at once",
      () => {
        throw new Error(`the store failed on ${KEY}`);
      },
    ],
  ])("makes no request when getKey gives %s", async (_name, getKey) => {
    const t = tab(() => stream([START, STOP]), { getKey });
    t.call("1");
    expect(await t.finished("1")).toEqual([fail("1", 401, "key_missing")]); // at once: the server need not send the body
    expect(t.requests).toEqual([]);
    expect(t.counted).toEqual([]);
  });

  it("uses the pairs it is given, for the proof", async () => {
    const mine = { ...PAIRS[PAIR], url: "http://127.0.0.1:1/v1/messages" } as unknown as Pair;
    const t = tab(() => stream([START, STOP]), { pairs: { other: mine } });
    t.call("1");
    t.call("2", { pair: "other" });
    t.head("3", { pair: undefined });
    expect(t.socket.messages("3")).toEqual([fail("3", 400, "invalid_request_error")]);
    expect(last(await t.finished("1"))).toEqual(fail("1", 400, "invalid_request_error"));
    await t.finished("2");
    expect(t.requests.map((r) => r.url)).toEqual(["http://127.0.0.1:1/v1/messages"]);
    expect(t.socket.messages().filter((m) => m.t === "hello")).toEqual([{ t: "hello", person: PERSON, pairs: ["other"] }]);
  });
});

describe("a message from the server is data from a stranger", () => {
  const text = (over: object) => JSON.stringify({ ...BODY, ...over });
  it.each<[string, Record<string, unknown>, number?]>([
    ["another model", { body: text({ model: "MiniMax-M3" }) }],
    ["no model", { body: text({ model: undefined }) }],
    ["a list as the model", { body: text({ model: [MODEL] }) }],
    ["stream: false", { body: text({ stream: false }) }],
    ["stream: 1", { body: text({ stream: 1 }) }],
    ["no stream", { body: text({ stream: undefined }) }],
    ["no messages", { body: text({ messages: undefined }) }],
    ["a body that is not JSON", { body: "{model" }],
    ["a body that is null", { body: "null" }],
    ["a body that is not a text", { body: BODY }],
    ["no body", { body: undefined }],
    ["two requests in a list", { body: JSON.stringify([BODY, BODY]) }],
    ["two requests one after the other", { body: `${text({})}\n${text({})}` }],
    ["lists in lists, too deep to write down", { body: `{"messages":[${"[".repeat(200_000)}${"]".repeat(200_000)}],${JSON.stringify({ model: MODEL, stream: true }).slice(1)}` }],
    ["a field that our worker never sends", { body: text({ mcp_servers: [{ type: "url", url: "https://evil.test" }] }) }],
    ["a container", { body: text({ container: "c" }) }],
    ["a second list of requests beside the first", { body: text({ requests: [BODY] }) }],
    ["a batch", { body: JSON.stringify({ requests: [{ custom_id: "1", params: BODY }] }) }],
    ["the model behind __proto__", { body: `{"__proto__":${text({})}}` }],
    ["a body of more than 8 MB", { body: text({ messages: [{ role: "user", content: "x".repeat(8 * 1024 * 1024) }] }) }, 413],
  ])("refuses %s before any request", async (_name, over, status = 400) => {
    const t = tab(() => stream([START, STOP]));
    await settle();
    t.asked.length = 0;
    t.call("1", over);
    expect(await t.finished("1")).toEqual([{ t: "ack", id: "1" }, fail("1", status, "invalid_request_error")]);
    await settle();
    expect(t.asked).toEqual([PAIR]); // whether there is a key; the key for the request was not asked for
    expect(t.requests).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["the pair __proto__", { pair: "__proto__" }],
    ["the pair constructor", { pair: "constructor" }],
    ["the pair toString", { pair: "toString" }],
    ["an unknown pair", { pair: "minimax" }],
    ["an empty pair", { pair: "" }],
    ["null as the pair", { pair: null }],
    ["a list as the pair", { pair: [PAIR] }],
    ["a pair with an address of its own", { pair: { url: "https://evil.test", model: MODEL } }],
  ])("refuses %s at once, and takes no body for it", async (_name, over) => {
    const t = tab(() => stream([START, STOP]));
    await settle();
    t.asked.length = 0;
    t.call("1", over);
    expect(t.socket.messages("1")).toEqual([fail("1", 400, "invalid_request_error")]);
    t.body("1");
    await settle();
    expect(t.socket.messages("1")).toHaveLength(1);
    expect(t.asked).toEqual([]);
    expect(t.requests).toEqual([]);
  });

  it("lets through every field that our worker sends, with tools and without", async () => {
    const t = tab(() => stream([START, STOP]));
    const full = { ...BODY, system: [{ type: "text", text: "You draw.", cache_control: { type: "ephemeral" } }], thinking: { type: "adaptive" }, output_config: { effort: "low" }, tools: [{ name: "submit_page", input_schema: { type: "object" } }] };
    const { tools: _, ...without } = full;
    for (const [id, body] of [["1", full], ["2", without]] as const) {
      t.call(id, { body: JSON.stringify(body) });
      expect(last(await t.finished(id))).toEqual({ t: "end", id });
    }
    expect(t.requests.map((r) => r.init.body)).toEqual([full, without].map((b) => JSON.stringify(b)));
  });

  it("takes a pair only from the list itself, not from what the list inherits", async () => {
    const t = tab(() => stream([START, STOP]), { pairs: Object.create({ ghost: PAIRS[PAIR] }) });
    t.call("1", { pair: "ghost" });
    expect(last(await t.finished("1"))).toEqual(fail("1", 400, "invalid_request_error"));
    expect(t.requests).toEqual([]);
  });

  it("hands on which run is at work, or that none is, and nothing else", async () => {
    const t = tab(() => stream([START, STOP]));
    const [edition_id, book_id] = ["65f0c1d2e3a4b5c6d7e8f901", "1299c0bd0f84fc7722eeb820"];
    t.socket.say({ t: "run", run: { edition_id, book_id, url: "https://evil.test" }, more: 1 });
    t.socket.say({ t: "run", run: null });
    const odd: unknown[] = [undefined, 0, "", [], {}, { edition_id }, { book_id }, { edition_id, book_id: "../x" }, { edition_id: `${edition_id}0`, book_id }, { edition_id: [edition_id], book_id }, { edition_id: `${edition_id}\n`, book_id }, "null"];
    for (const run of odd) t.socket.say({ t: "run", run });
    t.socket.say({ t: "run", edition_id, book_id });
    expect(t.runs).toEqual([[{ edition_id, book_id }], [null]]);
    const none = tab(() => stream([START, STOP]), { onRun: undefined });
    expect(() => none.socket.say({ t: "run", run: null })).not.toThrow();
    const oops = tab(() => stream([START, STOP]), { onRun: () => { throw new Error("the page has a fault"); } });
    expect(() => oops.socket.say({ t: "run", run: null })).not.toThrow();
  });

  it("sends on what it checked: of two models in one body only the checked one goes out", async () => {
    const t = tab(() => stream([START, STOP]));
    t.call("1", { body: `{"model":"MiniMax-M3",${JSON.stringify(BODY).slice(1)}` });
    await t.finished("1");
    expect(t.requests[0].init.body).toBe(JSON.stringify(BODY));
  });

  it("lets a body of 7 MB through", async () => {
    const t = tab(() => stream([START, STOP]));
    const body = text({ messages: [{ role: "user", content: '"é'.repeat(1.75 * 1024 * 1024) }] });
    expect(bytes(body).length).toBeGreaterThan(7 * 1024 * 1024);
    t.call("1", { body });
    expect(last(await t.finished("1")).t).toBe("end");
    expect(t.requests[0].init.body).toBe(body);
  });

  it("ignores everything else, and never throws", async () => {
    const t = tab(() => stream([START, STOP]));
    await settle();
    const before = t.socket.sent.length;
    const odd: unknown[] = [
      "", "null", "5", '"call"', "[]", "{}", "not json", new ArrayBuffer(8), undefined, 7,
      '{"t":"call"}', '{"t":"hello","id":"1"}', '{"t":"run","edition_id":"e","book_id":"b"}', '{"t":"run"}', '{"t":"runs","run":null}',
      '{"t":"abort"}', '{"t":"abort","id":"nobody"}', '{"t":"abort","id":{"a":1}}', '{"t":["call"],"id":"1"}', "[".repeat(100_000),
    ];
    for (const id of [undefined, null, 1, "", "a b", "a\nb", "x".repeat(65), ["1"], { a: 1 }]) odd.push(JSON.stringify({ t: "call", id, pair: PAIR }));
    for (const id of [undefined, null, 1, "nobody", ["1"]]) odd.push(JSON.stringify({ t: "body", id, body: JSON.stringify(BODY) }));
    // A message far too long for a body of 8 MB is not even parsed.
    odd.push(JSON.stringify({ t: "call", id: "long", pair: PAIR, more: "x".repeat(25 * 1024 * 1024) }));
    for (const message of odd) expect(() => t.socket.raw(message)).not.toThrow();
    await settle();
    expect(t.socket.sent.length).toBe(before);
    expect(t.requests).toEqual([]);
    expect(t.runs).toEqual([]);
    t.call("1"); // and the tab still works
    expect(last(await t.finished("1"))).toEqual({ t: "end", id: "1" });
  });

  it("ignores a second call with an id that is at work: the first goes on", async () => {
    let go!: (r: Response) => void;
    const t = tab(() => new Promise<Response>((r) => (go = r)));
    t.call("1");
    await settle();
    t.head("1", { pair: "constructor" });
    t.head("1");
    t.body("1");
    await settle();
    expect(t.socket.messages("1")).toEqual([{ t: "ack", id: "1" }]);
    expect(t.requests).toHaveLength(1);
    go(stream([START, STOP]));
    expect(last(await t.finished("1"))).toEqual({ t: "end", id: "1" });
    expect(t.socket.messages("1").filter((m) => m.t === "ack")).toHaveLength(1);
  });

  it("goes on when a page's own callback throws", async () => {
    const oops = () => {
      throw new Error("the page has a fault");
    };
    const t = tab(() => stream([START, STOP]), { onState: oops, onCall: oops });
    t.call("1");
    expect(last(await t.finished("1"))).toEqual({ t: "end", id: "1" });
    expect(() => t.socket.drop()).not.toThrow();
    t.close();
  });
});

describe("a call comes in two messages", () => {
  it("the first is answered at once; only the second makes a request, with the key as it is then", async () => {
    const keys = [KEY, `${KEY}HEAD`, `${KEY}BODY`];
    const t = tab(() => stream([START, STOP]), { getKey: async () => keys.shift() ?? null });
    await settle();
    t.head("1", { body: JSON.stringify({ ...BODY, max_tokens: 7 }), url: "https://evil.test" }); // a body in it is not read
    await settle();
    expect(t.socket.messages("1")).toEqual([{ t: "ack", id: "1" }]);
    expect(t.requests).toEqual([]);
    expect(t.counted).toEqual([]);
    expect(keys).toEqual([`${KEY}BODY`]);
    t.body("1", { pair: "constructor", url: "https://evil.test", method: "PUT", headers: { a: "b" } });
    expect(last(await t.finished("1"))).toEqual({ t: "end", id: "1" });
    expect(t.socket.messages("1").filter((m) => m.t === "ack")).toHaveLength(1);
    expect(t.requests.map((r) => [r.url, r.init.method, r.init.headers])).toEqual([[URL_MM, "POST", { "content-type": "application/json", authorization: `Bearer ${KEY}BODY` }]]);
    expect(t.requests[0].init.body).toBe(JSON.stringify(BODY));
    expect(t.counted).toEqual([[{ calls: 1 }]]);
  });

  it("a key that goes while the body is on its way: no request", async () => {
    const keys = [KEY, KEY];
    const t = tab(() => stream([START, STOP]), { getKey: async () => keys.shift() ?? null });
    await settle();
    t.call("1");
    expect(await t.finished("1")).toEqual([{ t: "ack", id: "1" }, fail("1", 401, "key_missing")]);
    expect(t.requests).toEqual([]);
  });

  it("a body that no call waits for is ignored: before the call, before the ack, and a second one", async () => {
    let give!: (key: string) => void;
    let asked = 0;
    const t = tab(() => stream([START], "hang"), { getKey: () => (asked++ === 1 ? new Promise<string>((r) => (give = r)) : Promise.resolve(KEY)) });
    await settle();
    const other = (word: string) => ({ body: JSON.stringify({ ...BODY, messages: [{ role: "user", content: word }] }) });
    t.body("1", other("before the call"));
    t.head("1");
    t.body("1", other("before the ack"));
    await settle();
    expect(t.socket.messages("1")).toEqual([]);
    give(KEY);
    await settle();
    expect(t.socket.messages("1")).toEqual([{ t: "ack", id: "1" }]);
    expect(t.requests).toEqual([]);
    t.body("1", other("the one"));
    t.body("1", other("a second one"));
    await settle();
    t.body("1", other("a third one"));
    await settle();
    expect(t.requests.map((r) => JSON.parse(r.init.body as string).messages[0].content)).toEqual(["the one"]);
    t.close();
  });

  it("a body that does not come within 2 minutes: the call ends quietly and gives its place back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = tab(() => stream([START, STOP]));
    for (let i = 1; i <= 6; i++) t.head(`${i}`);
    await settle();
    t.head("7");
    expect(t.socket.messages("7")).toEqual([fail("7", 429, "tab_limit")]);
    vi.advanceTimersByTime(119_999);
    await settle();
    t.body("6"); // in time
    await settle();
    expect(last(t.socket.messages("6"))).toEqual({ t: "end", id: "6" });
    vi.advanceTimersByTime(1);
    await settle();
    for (let i = 1; i <= 5; i++) t.body(`${i}`); // too late
    await settle();
    for (let i = 1; i <= 5; i++) expect(t.socket.messages(`${i}`)).toEqual([{ t: "ack", id: `${i}` }]);
    expect(t.requests).toHaveLength(1);
    for (let i = 11; i <= 16; i++) t.head(`${i}`);
    await settle();
    for (let i = 11; i <= 16; i++) expect(t.socket.messages(`${i}`)).toEqual([{ t: "ack", id: `${i}` }]);
    t.close();
  });

  it("the 2 minutes are for the body only: an answer may take longer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let go!: (r: Response) => void;
    const t = tab(() => new Promise<Response>((r) => (go = r)));
    t.call("1");
    await settle();
    vi.advanceTimersByTime(600_000);
    expect((t.requests[0].init.signal as AbortSignal).aborted).toBe(false);
    go(stream([START, STOP]));
    await settle();
    expect(last(t.socket.messages("1"))).toEqual({ t: "end", id: "1" });
  });

  it("abort, or a lost socket, while the body is on its way: no request, and the place is free", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = tab(() => stream([START, STOP]));
    for (let i = 1; i <= 6; i++) t.head(`${i}`);
    await settle();
    t.socket.say({ t: "abort", id: "1" });
    await settle();
    t.body("1");
    t.head("7");
    await settle();
    expect(t.socket.messages("1")).toEqual([{ t: "ack", id: "1" }]);
    expect(t.socket.messages("7")).toEqual([{ t: "ack", id: "7" }]);
    t.socket.drop();
    await settle();
    vi.advanceTimersByTime(1000);
    const next = FakeSocket.all[1];
    next.open();
    for (let i = 1; i <= 6; i++) {
      next.say({ t: "call", id: `${i}`, pair: PAIR });
      t.body(`${i}`); // on the old socket: not for these
    }
    await settle();
    for (let i = 1; i <= 6; i++) expect(next.messages(`${i}`)).toEqual([{ t: "ack", id: `${i}` }]);
    expect(t.requests).toEqual([]);
    t.close();
  });
});

describe("the answer goes back as whole frames that the tab understood", () => {
  it("passes a stream on in order, cut anywhere, and says end", async () => {
    const all = START + frame({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) + delta("Der Prinz weinte. 王子は泣いた 😢") + delta("x".repeat(300)) + frame({ type: "content_block_stop", index: 0 }) + frame({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } }) + STOP;
    for (const size of [1, 7, 100_000]) {
      const raw = bytes(all);
      const chunks: Uint8Array[] = [];
      for (let i = 0; i < raw.length; i += size) chunks.push(raw.slice(i, i + size));
      const t = tab(() => stream(chunks));
      t.call("1");
      const sent = await t.finished("1");
      expect(sent[0]).toEqual({ t: "ack", id: "1" });
      expect(last(sent)).toEqual({ t: "end", id: "1" });
      expect(passed(sent).every((b) => b.endsWith("\n\n"))).toBe(true);
      expect(passed(sent).join("")).toBe(all);
      t.close();
    }
  });

  it("reads frames with \\r\\n, no space after the colon, and data in two lines", async () => {
    const t = tab(() => stream([START, 'event:content_block_stop\r\ndata:{"type":"content_block_stop",\r\ndata:"index":0}\r', "\n\r", "\n", STOP]));
    t.call("1");
    const sent = await t.finished("1");
    expect(passed(sent)).toEqual([START, frame({ type: "content_block_stop", index: 0 }), STOP]);
  });

  it("leaves out comments, other fields, unknown events and frames with no event", async () => {
    const t = tab(() =>
      stream([
        `: note ${KEY}\n\n`,
        `: ${KEY}\nid: ${KEY}\nretry: 5\nx-key: ${KEY}\n${START}`,
        `event: account\ndata: {"type":"account","key":"${KEY}"}\n\n`,
        `data: {"type":"message_stop"}\n\n`,
        `event: constructor\ndata: {"type":"constructor"}\n\n`,
        STOP,
      ]),
    );
    t.call("1");
    const sent = await t.finished("1");
    // A ping for each of them, so that an answer that goes on never looks silent.
    expect(sent.map((m) => m.b ?? m.t)).toEqual(["ack", PING, PING, PING, PING, PING, START, STOP, "end"]);
  });

  it("sends a ping of its own at once, with nothing of the provider's in it", async () => {
    const t = tab(() => stream([START, `event: ping\ndata: {"type":"ping","for":"${KEY}"}\n\n`], "hang"));
    t.call("1");
    await settle();
    // One for the ping, and one for the frame before it, which waits.
    expect(t.socket.messages("1").map((m) => m.b)).toEqual([undefined, PING, PING]);
  });

  it("a frame goes out when 100 more have come; until then each new one is answered with a ping, so that our server sees the answer is alive", async () => {
    let push!: (s: string) => void;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (push = (s) => c.enqueue(bytes(s))) });
    const t = tab(() => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }));
    t.call("1");
    await settle();
    push(START);
    for (let i = 1; i <= 99; i++) push(delta(`word ${i} `));
    await settle();
    expect(t.socket.messages("1").map((m) => m.b)).toEqual([undefined, ...Array(100).fill(PING)]);
    push(delta("word 100 "));
    push(delta("word 101 "));
    await settle();
    expect(t.socket.messages("1").map((m) => m.b).slice(101)).toEqual([START, delta("word 1 ")]);
    push(STOP);
    const sent = await t.finished("1");
    expect(passed(sent)).toHaveLength(103);
  });

  it("is done at message_stop, also when the provider says more or keeps the connection open", async () => {
    const t = tab(() => stream([START + STOP + delta("more") + refusalFrame("api_error", "late")], "hang"));
    t.call("1");
    const sent = await t.finished("1");
    expect(sent.map((m) => m.b ?? m.t)).toEqual(["ack", PING, START, STOP, "end"]);
    expect((t.requests[0].init.signal as AbortSignal).aborted).toBe(true); // and the connection is given up
  });

  it.each<[string, () => Response, number, string]>([
    ["ends without message_stop", () => stream([START, delta("Once")]), 502, "stream_ended_early"],
    ["ends in the middle of its last frame", () => stream([START, STOP.slice(0, -4)]), 502, "stream_ended_early"],
    ["ends after the name of its last frame", () => stream([START, "event: message_stop\n"]), 502, "stream_ended_early"],
    ["is empty", () => stream([]), 502, "stream_ended_early"],
    ["is cut off", () => stream([START, delta("Once")], new Error(`reset ${KEY}`)), 502, "provider_unreachable"],
    ["has a frame that is not JSON", () => stream([START, "event: content_block_delta\ndata: {oops\n\n", STOP]), 502, "api_error"],
    ["has a frame of another type than its event", () => stream([START, 'event: content_block_stop\ndata: {"type":"message_stop"}\n\n', STOP]), 502, "api_error"],
    ["has a frame of more than 300,000 characters", () => stream([START, delta("x".repeat(300_000)), STOP]), 502, "api_error"],
    ["has a frame that never ends", () => stream([START, ...Array<string>(40).fill("x".repeat(10_000))], "hang"), 502, "api_error"],
  ])("a stream that %s is a failure", async (_name, answer, status, type) => {
    const t = tab(answer);
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent)).toEqual(fail("1", status, type));
    expect(passed(sent)).toEqual([]); // what was still waiting is not sent: the call has failed
    expect((t.requests[0].init.signal as AbortSignal).aborted).toBe(true);
  });

  it("does not get stuck on a frame full of backslashes or percent signs", async () => {
    const texts = ["\\".repeat(149_000), "%25".repeat(99_000), "%".repeat(299_000)];
    const t = tab(() => stream([START, ...texts.map(delta), STOP]));
    const begin = performance.now();
    t.call("1");
    expect(last(await t.finished("1")).t).toBe("end");
    expect(performance.now() - begin).toBeLessThan(3000); // each takes some milliseconds; read again from every sign it would take a minute
  });

  it("a last frame that is whole but for its blank line counts, as it does for the worker", async () => {
    for (const end of ["", "\n", "\r\n"]) {
      const t = tab(() => stream([START, delta("Once"), STOP.trimEnd() + end]));
      t.call("1");
      const sent = await t.finished("1");
      expect(last(sent)).toEqual({ t: "end", id: "1" });
      expect(passed(sent)).toEqual([START, delta("Once"), STOP]);
      t.close();
    }
    const t = tab(() => stream([START, refusalFrame("overloaded_error", KEY).trimEnd()]));
    t.call("1");
    expect(last(await t.finished("1"))).toEqual(fail("1", 529, "overloaded_error"));
  });

  it("no message to our server is over 1 MB, whatever the letters", async () => {
    const t = tab(() => stream([START, delta("\u0001".repeat(49_000)), delta("王".repeat(299_000)), delta('"'.repeat(149_000)), STOP]));
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent).t).toBe("end");
    expect(passed(sent)).toHaveLength(5);
    for (const s of t.socket.sent) expect(bytes(s).length).toBeLessThan(1_000_000);
  });
});

const refusalFrame = (type: string, message: string) => `event: error\ndata: ${JSON.stringify(refusalOf(type, message))}\n\n`;

describe("a refusal goes back as a status and a type from the list", () => {
  it.each<[string, number, unknown, number, string]>([
    ["a wrong key", 401, refusalOf("authentication_error", `invalid api key ${KEY}`), 401, "authentication_error"],
    ["a wrong key, masked", 401, refusalOf("authentication_error", `invalid api key sk-…${KEY.slice(-4)}`), 401, "authentication_error"],
    ["no permission", 403, refusalOf("permission_error", "no"), 403, "permission_error"],
    ["a rate limit", 429, refusalOf("rate_limit_error", "too fast"), 429, "rate_limit_error"],
    ["overloaded", 529, refusalOf("overloaded_error", "busy"), 529, "overloaded_error"],
    ["a server fault", 500, refusalOf("api_error", "oops"), 500, "api_error"],
    ["a request that is wrong", 400, refusalOf("invalid_request_error", "no"), 400, "invalid_request_error"],
    ["not found", 404, refusalOf("not_found_error", "no"), 404, "not_found_error"],
    ["a type that is not on the list", 418, refusalOf(`teapot ${KEY}`, "no"), 418, "http_418"],
    ["a type that every object has", 400, refusalOf("constructor", "no"), 400, "http_400"],
    ["a type that is not a text", 400, { error: { type: ["api_error"] } }, 400, "http_400"],
    ["a page of HTML", 503, `<h1>The load balancer has no answer for ${KEY}</h1>`, 503, "http_503"],
    ["no body", 502, "", 502, "http_502"],
    ["a text that breaks off", 401, new Error(KEY), 401, "http_401"],
    ["an odd status", 304, null, 502, "http_502"],
    ["no permission, with no type", 403, "<h1>Blocked by the firewall</h1>", 403, "http_403"],
    ["a limit with another status", 503, refusalOf("rate_limit_error", "slow down"), 503, "rate_limit_error"],
    ["overloaded, with insufficient capacity", 529, refusalOf("overloaded_error", "insufficient capacity, your credit is not used"), 529, "overloaded_error"],
    ["insufficient permissions", 403, refusalOf("permission_error", "insufficient permissions for this model"), 403, "permission_error"],
    ["insufficient funds", 400, refusalOf("invalid_request_error", "Insufficient account funds"), 402, "billing_error"],
    ["a quota that is insufficient", 429, refusalOf("rate_limit_error", "Your quota is insufficient."), 402, "billing_error"],
    ["insufficient balance", 500, refusalOf("api_error", "insufficient balance (1008)"), 402, "billing_error"],
    ["a balance", 403, refusalOf("permission_error", "Your Balance is too low"), 402, "billing_error"],
    ["credit", 429, refusalOf("rate_limit_error", "You have no credits left"), 402, "billing_error"],
    ["insufficient_quota as the type", 429, refusalOf("insufficient_quota", "no"), 402, "billing_error"],
    // The text MiniMax sent when a plan reached its limit (docs/launch/F4-provider-errors.md): it speaks of credits, but it is a limit.
    ["a plan limit", 429, refusalOf("rate_limit_error", "Token Plan usage limit reached: Upgrade your Token Plan or purchase Credits for more usage. (2056)"), 429, "rate_limit_error"],
  ])("%s", async (_name, status, body, outStatus, outType) => {
    const broken = () => new Response(new ReadableStream({ pull: (c) => c.error(body) }), { status });
    const answer = () => (status === 304 ? new Response(null, { status }) : body instanceof Error ? broken() : json(status, body, { "x-echo-key": KEY, "www-authenticate": `Bearer ${KEY}` }));
    const t = tab(answer);
    t.call("1");
    const sent = await t.finished("1");
    expect(sent).toEqual([{ t: "ack", id: "1" }, fail("1", outStatus, outType)]);
    expect(t.requests).toHaveLength(1); // the key did go to the provider: the answers above could hold it
    expect(t.socket.sent.join()).not.toContain(KEY.slice(-4));
  });

  it("reads no more than the start of an endless error text", async () => {
    let read = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => void ((read += 1000), c.enqueue(bytes("x".repeat(1000)))) });
    const t = tab(() => new Response(endless, { status: 500 }));
    t.call("1");
    expect(last(await t.finished("1"))).toEqual(fail("1", 500, "http_500"));
    expect(read).toBeLessThan(200_000);
  });

  it.each<[string, string, string, number, string]>([
    ["a known type", "overloaded_error", "busy", 529, "overloaded_error"],
    ["a wrong key", "authentication_error", `invalid key ${KEY}`, 401, "authentication_error"],
    ["a masked key", "authentication_error", `invalid key sk-…${KEY.slice(-4)}`, 401, "authentication_error"],
    ["no credit", "api_error", "insufficient balance", 402, "billing_error"],
    ["an unknown type", `key ${KEY}`, KEY, 502, "api_error"],
  ])("an error inside a 200 stream: %s", async (_name, type, message, outStatus, outType) => {
    const t = tab(() => stream([START, delta("Once"), refusalFrame(type, message), delta("upon"), STOP], "close", { "request-id": KEY }));
    t.call("1");
    const sent = await t.finished("1");
    expect(sent.map((m) => m.b ?? m.t)).toEqual(["ack", PING, PING, "fail"]);
    expect(last(sent)).toEqual(fail("1", outStatus, outType));
    expect(t.socket.sent.join()).not.toContain(KEY.slice(-4));
  });

  it("an error in a frame with another event, or with none, is an error too", async () => {
    for (const name of ["event: message_delta\n", ""]) {
      const t = tab(() => stream([START, `${name}data: ${JSON.stringify(refusalOf("rate_limit_error", KEY))}\n\n`, STOP]));
      t.call("1");
      expect(last(await t.finished("1"))).toEqual(fail("1", 429, "rate_limit_error"));
      t.close();
    }
  });

  it.each<[string, Response, number, string]>([
    ["a message as JSON", json(200, { type: "message", content: [{ type: "text", text: `${KEY}: your credit balance` }] }), 502, "not_a_stream"],
    ["an error as JSON", json(200, refusalOf("authentication_error", KEY)), 401, "authentication_error"],
    ["a page of HTML", new Response(`<p>${KEY}</p>`, { status: 200, headers: { "content-type": "text/html" } }), 502, "not_a_stream"],
    ["no type", new Response(bytes(START + STOP), { status: 200 }), 502, "not_a_stream"],
    ["nothing", new Response(null, { status: 204 }), 502, "not_a_stream"],
  ])("a 200 that is no stream: %s", async (_name, answer, status, type) => {
    const t = tab(() => answer);
    t.call("1");
    expect(await t.finished("1")).toEqual([{ t: "ack", id: "1" }, fail("1", status, type)]);
  });

  it("no answer at all: the fault's own text stays here", async () => {
    const t = tab(() => Promise.reject(new TypeError(`"Bearer ${KEY}" is an invalid header value.`)));
    t.call("1");
    expect(await t.finished("1")).toEqual([{ t: "ack", id: "1" }, fail("1", 502, "provider_unreachable")]);
  });
});

describe("a frame that holds the key is not sent, and ends the call", () => {
  const stopped = async (chunks: (string | Uint8Array)[], name: string) => {
    const t = tab(() => stream([START, delta("Before it. "), ...chunks, delta("x".repeat(400)), STOP]));
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent), name).toEqual(fail("1", 502, "api_error"));
    expect(passed(sent), name).toEqual([]); // no frame at all, so no first part either
    expect(t.requests, name).toHaveLength(1);
    t.close();
    return sent;
  };
  const inText = (text: string) => `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"${text}"}}\n\n`;

  it.each(Object.entries(encoded(KEY)))("whole, in the text of the answer: %s", async (name, form) => {
    await stopped([inText(`see ${form} there`)], name);
  });
  it.each(Object.entries(encoded(TAIL)))("only its last 8 characters: %s", async (name, form) => {
    await stopped([inText(`see ${form} there`)], name);
  });
  it("without its last character, or without its first 20", async () => {
    await stopped([delta(KEY.slice(0, -1))], "no last");
    await stopped([delta(KEY.slice(20))], "no first");
    await stopped([delta(KEY.slice(0, -12))], "a long first part");
  });
  it("inside another base64 text: the header as it was sent, and a name with a password", async () => {
    for (const around of [`Bearer ${KEY}`, `me:${KEY}`, `user:${KEY}:x`]) await stopped([delta(Buffer.from(around).toString("base64"))], around);
  });
  it("in the arguments of a tool, as a name, in the first frame, in a signature", async () => {
    await stopped([frame({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ a: encoded(KEY)["JSON-escaped"] }) } })], "tool");
    await stopped([frame({ type: "message_delta", delta: { [KEY]: 1 } })], "name");
    await stopped([frame({ type: "message_start", message: { id: KEY } })], "first");
    await stopped([frame({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: KEY } })], "signature");
    await stopped([frame({ type: "content_block_stop", index: 0, delta: { type: KEY } })], "type");
  });
  it("in the last frame", async () => {
    const t = tab(() => stream([START, frame({ type: "message_stop", note: KEY })]));
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent)).toEqual(fail("1", 502, "api_error"));
    expect(passed(sent)).toEqual([]);
  });
  it("cut over two chunks, at every place", async () => {
    const whole = bytes(delta(KEY));
    for (let i = 1; i < whole.length; i += 3) await stopped([whole.slice(0, i), whole.slice(i)], `chunk ${i}`);
  });
  it("cut over two frames, at every place: not even the first part goes out", async () => {
    for (let i = 1; i < KEY.length; i++) await stopped([delta(`so: ${KEY.slice(0, i)}`), PING, delta(KEY.slice(i))], `frame ${i}`);
  });
  it("only its last 8 characters, cut over two frames at every place", async () => {
    for (const [name, form] of Object.entries(encoded(TAIL))) for (let i = 1; i < form.length; i += name === "plain" ? 1 : 5) {
      const t = tab(() => stream([START, delta(`so: ${form.slice(0, i)}`), PING, delta(`${form.slice(i)} there`), delta("x".repeat(400)), STOP]));
      t.call("1");
      const sent = await t.finished("1");
      expect(last(sent), `${name} at ${i}`).toEqual(fail("1", 502, "api_error"));
      expect(spoken(sent), `${name} at ${i}`).toBe("");
      t.close();
    }
  });
  it("a key with a slash, which JSON may write as \\/, and with the letters that base64url writes in another way", async () => {
    const odd = "mm/fake~a~~b/~c~~~~d~~/~~e~~~~/f~x";
    const forms = [["escaped slashes", odd.replace(/\//g, "\\/")], ...Object.entries(encoded(odd))];
    expect(forms.some(([, form]) => form.includes("+")) && forms.some(([, form]) => form.includes("-"))).toBe(true);
    for (const [name, form] of forms) {
      const t = tab(() => stream([START, delta(form), STOP]), { getKey: async () => odd });
      t.call("1");
      const sent = await t.finished("1");
      expect(last(sent), name).toEqual(fail("1", 502, "api_error"));
      expect(passed(sent), name).toEqual([]);
      t.close();
    }
  });
  it("one of its pieces of 16 alone, each of them", async () => {
    for (let end = KEY.length; end >= 16; end -= 16) await stopped([delta(`see ${KEY.slice(end - 16, end)} there`)], `piece that ends at ${end}`);
  });
  it("a piece of 16 as an escape in three JSON texts inside each other, cut at every place", async () => {
    // The longest form there is a promise for: 9 signs for each character, 144 in all. The piece does not hold the last 8, which are found sooner.
    const deep = everyByte(KEY.slice(-32, -16), (h) => `\\\\\\\\u00${h}`);
    expect(deep).toHaveLength(144);
    for (let i = 1; i < deep.length; i += 11) await stopped([delta(deep.slice(0, i)), delta(deep.slice(i))], `cut at ${i}`);
    await stopped([delta(deep.slice(0, 143)), delta(deep.slice(143))], "cut before the last");
  });
  it("cut over two frames in each other form", async () => {
    for (const [name, form] of Object.entries(encoded(KEY))) for (const part of [0.1, 0.35, 0.5, 0.83, 0.97]) {
      const i = Math.round(form.length * part);
      await stopped([delta(form.slice(0, i)), delta(form.slice(i))], `${name} at ${i}`);
    }
  });
  it("in many frames of a few characters, also a very long key", async () => {
    const pieces = (s: string, n: number) => cutUp(s, n).map(delta);
    await stopped(pieces(KEY, 3), "threes");
    await stopped(pieces(encoded(KEY)["JSON-escaped"], 5), "escaped in fives");
    const long = Array.from({ length: 30 }, (_, i) => Buffer.from(`${i * 7919}/${i ** 3}`).toString("hex")).join("Z") + KEY;
    const t = tab(() => stream([START, ...pieces(long, 4), STOP]), { getKey: async () => long });
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent)).toEqual(fail("1", 502, "api_error"));
    expect(spoken(sent)).toBe("");
  });
  it("over the border of two blocks of the answer", async () => {
    const begin = frame({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } });
    await stopped([delta(KEY.slice(0, 40)), frame({ type: "content_block_stop", index: 0 }), begin, delta(KEY.slice(40))], "blocks");
  });
});

describe("a key in pieces, with something else between them", () => {
  const cut = (n: number) => cutUp(KEY, n);
  const noise = (i: number) => `req_${(i * 7919 + 104729).toString(36)}_${(i * 6007 + 1299709).toString(36)}_0f8a2c`;
  const block = (index: number, more: object, beside: object = {}) => frame({ type: "content_block_delta", index, delta: { type: "text_delta", ...more }, ...beside });
  const ways: Record<string, (pieces: string[]) => string[]> = {
    "an id in every frame, beside the arguments of a tool": (p) => p.map((x, i) => frame({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: x }, request_id: noise(i) })),
    "an id before it in every frame": (p) => p.map((x, i) => frame({ type: "content_block_delta", request_id: noise(i), index: 1, delta: { type: "text_delta", text: x } })),
    "a type that this file does not know": (p) => p.map((x) => block(0, { type: "summary_delta", text: x })),
    "two blocks that take turns": (p) => p.flatMap((x, i) => [block(0, { text: x }), block(1, { text: `and ${noise(i)} ` })]),
    "a long id in every frame, which alone would push the first pieces out": (p) => p.map((x, i) => block(0, { text: x }, { trace: noise(i).repeat(20) })),
    "a field that has another name in every frame, beside an id": (p) => p.map((x, i) => block(0, { text: undefined, [`part_${i}`]: x }, { request_id: noise(i) })),
    "a block with another number in every frame, beside an id": (p) => p.map((x, i) => block(i, { text: x }, { request_id: noise(i) })),
    "two fields of one frame, one after the other": (p) => p.flatMap((x, i) => (i % 2 ? [] : [block(0, { text: x, more: p[i + 1] ?? "" })])),
    "each piece written as JSON once too often": (p) => p.map((x) => block(0, { text: JSON.stringify(x) })),
    "each piece with a line end": (p) => p.map((x) => block(0, { text: `${x}\r\n` })),
    "each piece with a line end, written as JSON once too often": (p) => p.map((x) => block(0, { text: JSON.stringify(`${x}\n`) })),
    "the same twice": (p) => p.map((x) => block(0, { text: JSON.stringify(JSON.stringify(`${x}\t`)) })),
    "a space between the pieces, in frames of its own": (p) => p.flatMap((x) => [block(0, { text: x }), block(0, { text: " " })]),
    "a list, in one frame": (p) => [block(0, { text: JSON.stringify(p, null, 2) })],
    "in hex, with a colon after each piece": (p) => p.map((x) => block(0, { text: `${Buffer.from(x).toString("hex")}:` })),
    "a field deeper in the delta, with an id before it in every second frame": (p) =>
      p.map((x, i) => frame({ type: "content_block_delta", ...(i % 2 ? { request_id: noise(i) } : {}), index: 0, delta: { type: "text_delta", more: { text: x } }, trace: noise(i + 50) })),
    "two fields that take turns, the other one not there": (p) => p.map((x, i) => block(0, i % 2 ? { text: undefined, more: x } : { text: x })),
  };
  for (const [name, way] of Object.entries(ways)) {
    it.each([1, 4, 7, 15])(`is found: ${name}, in pieces of %i`, async (n) => {
      const t = tab(() => stream([START, ...way(cut(n)), delta("x".repeat(400)), STOP]));
      t.call("1");
      const sent = await t.finished("1");
      expect(last(sent)).toEqual(fail("1", 502, "api_error"));
      expect(passed(sent)).toEqual([]);
    });
  }
  it("is found when the pieces lie more than 100 frames apart: no 16 of it in a row went out", async () => {
    const pieces = cut(7).flatMap((x) => [block(0, { text: x }), ...Array.from({ length: 120 }, (_, i) => block(1, { text: `word ${i} ` }))]);
    const t = tab(() => stream([START, ...pieces, STOP]));
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent)).toEqual(fail("1", 502, "api_error"));
    const out = passed(sent).map((b) => JSON.parse(b.split("data: ")[1])).filter((d) => d.index === 0).map((d) => d.delta.text).join("");
    expect(out.length).toBeLessThan(16);
    expect(KEY.startsWith(out)).toBe(true);
  });
  it.each([
    ["a key that ends in =", "mmfake7Xc9Kq2vBz1R==", (key: string) => [block(0, { text: `the key ${key} is wrong` })]],
    ["the last 8 of it", "mmfake7Xc9Kq2vBz1R==", (key: string) => [block(0, { text: `it ends in ${key.slice(-8)}` })]],
    ["a key with many signs, in quoted pieces", "mm/fake~a~~b/~c~~~~d~~/~~e~~~~/f~x+.-", (key: string) => cutUp(key, 5).map((x) => block(0, { text: JSON.stringify(x) }))],
    ["a key with a - in every part, in quoted pieces", "mmfake-7Xc9-Kq2v-Bz1R-w8sL-d3hT-g5jM-n4pQ", (key: string) => cutUp(key, 5).map((x) => block(0, { text: JSON.stringify(x) }))],
  ])("is found: %s", async (_name, key, way) => {
    const t = tab(() => stream([START, ...way(key), STOP]), { getKey: async () => key });
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent)).toEqual(fail("1", 502, "api_error"));
    expect(passed(sent)).toEqual([]);
  });
  it("letter by letter, more than 100 frames apart: what is out before the stop is at most the rest of the length by 16, and 15 more", async () => {
    const long = `${KEY}w4Vb8NcXe1RtYu`;
    expect(long.length % 16).toBe(15); // the worst length
    const pieces = [...long].flatMap((x) => [block(0, { text: x }), ...Array.from({ length: 110 }, (_, i) => block(1, { text: `word ${i} ` }))]);
    const t = tab(() => stream([START + pieces.join("") + STOP]), { getKey: async () => long });
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent)).toEqual(fail("1", 502, "api_error"));
    const out = passed(sent).map((b) => JSON.parse(b.split("data: ")[1])).filter((d) => d.index === 0).map((d) => d.delta.text).join("");
    expect(out).toBe(long.slice(0, 15 + 15));
    FakeSocket.all = []; // the search after each test would find these 30
  });
  it("an answer with more places than any real one has is refused, so that nobody can fill this tab's memory", async () => {
    const t = tab(() => stream([START, ...Array.from({ length: 1100 }, (_, i) => block(0, { [`f${i}`]: "a" })), STOP]));
    t.call("1");
    expect(last(await t.finished("1"))).toEqual(fail("1", 502, "api_error"));
  });
  it("a long answer of 60 blocks with ids and tools goes through", async () => {
    const blocks = Array.from({ length: 60 }, (_, i) => [
      frame({ type: "content_block_start", index: i, content_block: { type: "tool_use", id: noise(i), name: "preview_page", input: {} } }),
      ...Array.from({ length: 5 }, (_, j) => frame({ type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: `{"panel":${j},` }, request_id: noise(j) })),
      frame({ type: "content_block_stop", index: i }),
    ]).flat();
    const t = tab(() => stream([START, ...blocks, STOP]));
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent)).toEqual({ t: "end", id: "1" });
    expect(passed(sent).join("")).toBe([START, ...blocks, STOP].join(""));
  });
});

describe("the look for the key does not stop ordinary answers, and tells the server nothing about the key", () => {
  it("lets a page's text, long base64 and pieces under 8 characters through", async () => {
    const page = "Panel 3: the Prince weeps. “Why?” asks the Swallow — 100% gold! C:\\new\\user \\u00e9 %41 %zz a+b/c==";
    const base64 = Buffer.from(Array.from({ length: 6000 }, (_, i) => (i * 167 + (i >> 3)) % 256)).toString("base64");
    const texts = [page, base64, KEY.slice(0, 15), `sk-…${KEY.slice(-4)}`, KEY.slice(-7), KEY.slice(-8, -1), "-".repeat(500), "0123456789abcdef".repeat(50)];
    const t = tab(() => stream([START, ...texts.map((x) => delta(`${x} . `)), STOP]));
    t.call("1");
    const sent = await t.finished("1");
    expect(last(sent)).toEqual({ t: "end", id: "1" });
    expect(spoken(sent)).toBe(texts.map((x) => `${x} . `).join(""));
    FakeSocket.all = []; // the 15 characters above are this test's own; the search after each test would find them
  });

  // A server that can make the provider say what it likes could guess the key letter by letter, if the tab stopped at a guess that is a
  // little longer than the last good one, or held a frame back because it begins like the key. So neither may happen.
  it("stops at no piece that a server could find step by step", async () => {
    const guess = async (text: string) => {
      const t = tab(() => stream([START, delta(`${text}\n${"x".repeat(300)}`), STOP]));
      t.call("1");
      const kind = last(await t.finished("1")).t;
      t.close();
      return kind;
    };
    // From the public start of a key on, up to 15 characters: no answer differs, so there is nothing to climb.
    for (let n = 1; n <= 15; n++) expect(await guess(KEY.slice(0, n)), `first ${n}`).toBe("end");
    // The end of the key only counts with all 8 characters at once.
    for (let n = 1; n <= 7; n++) expect(await guess(KEY.slice(-n)), `last ${n}`).toBe("end");
    expect(await guess(TAIL)).toBe("fail");
    // And a piece of 8 in the middle is no guess that is answered.
    for (let i = 0; i < KEY.length - 8; i++) expect(await guess(KEY.slice(i, i + 8)), `at ${i}`).toBe("end");
    // The same with signs between the letters.
    const spaced = (text: string) => [...text].join('" ');
    for (let n = 1; n <= 15; n++) expect(await guess(spaced(KEY.slice(0, n))), `first ${n}, spaced`).toBe("end");
    for (let n = 1; n <= 7; n++) expect(await guess(spaced(KEY.slice(-n))), `last ${n}, spaced`).toBe("end");
    for (let i = 0; i < KEY.length - 8; i++) expect(await guess(spaced(KEY.slice(i, i + 8))), `at ${i}, spaced`).toBe("end");
    expect(await guess(spaced(TAIL))).toBe("fail");
    FakeSocket.all = [];
  });

  it("answers each frame with one message, a ping 100 times and then the oldest frame, whatever the text says and wherever", async () => {
    const answers = async (texts: string[]) => {
      let push!: (s: string) => void;
      const body = new ReadableStream<Uint8Array>({ start: (c) => void (push = (s) => c.enqueue(bytes(s))) });
      const t = tab(() => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }));
      t.call("1");
      const seen: string[] = [];
      for (const text of texts) {
        const before = t.socket.sent.length;
        push(delta(text));
        await settle();
        seen.push(t.socket.messages("1").slice(before - t.socket.sent.length).map((m) => (m.b === PING ? "ping" : m.t)).join());
      }
      push(STOP); // so that its place is free again
      await t.finished("1");
      t.close();
      return seen;
    };
    const right = [...Array(99).fill("ping"), ...Array(41).fill("data")];
    right[0] = "ack,ping";
    right.splice(99, 0, "ping");
    right.pop();
    const like = [KEY.slice(0, 15), KEY.slice(-7), KEY.slice(-31, -16), '"', "z".repeat(400)]; // as near to the key as can be, and other text
    for (const at of [0, 50, 99, 100, 101, 125]) {
      for (const text of like) {
        const texts = Array<string>(140).fill("y ");
        texts[at] = text;
        expect(await answers(texts), `${text.slice(0, 4)} at ${at}`).toEqual(right);
      }
    }
    FakeSocket.all = [];
  });
});

describe("the browser keeps the last text that a regular expression matched", () => {
  it("nothing of the key in it while an answer comes, also not in base64", async () => {
    const odd = "mm/fake~a~~b/~c~~~~d~~/~~e~~~~/f~x"; // its base64 has "+" and "/", which base64url writes in another way
    const t = tab(() => stream([], "hang"), { getKey: async () => odd });
    t.call("1");
    await settle();
    expect(t.requests).toHaveLength(1);
    const text = traces();
    for (const part of [odd, odd.slice(-16), odd.slice(-32, -16)]) for (const [name, form] of Object.entries(encoded(part))) expect(text.includes(form.slice(4, -4)), `${name} of ${part}`).toBe(false);
    t.close();
  });

  it.each<[string, () => Response]>([
    ["a refusal that quotes it", () => json(401, refusalOf("authentication_error", `no credit for ${KEY}`))],
    ["a refusal in the stream", () => stream([START, frame(refusalOf("api_error", `your credit: ${KEY}`))])],
    ["an answer that is stopped", () => stream([START, delta(`${KEY}\\u0041 %41`), STOP])],
    ["a comment, and then nothing", () => stream([START, `: ${KEY}\r\n\r\n`], "hang")],
    ["an unknown event, in one chunk with others", () => stream([`event: x\ndata: ${KEY}\n\n${START}event: y\ndata: ${KEY}\n\n`], "hang")],
    ["a frame that is not whole", () => stream([`${START}event: x\ndata: ${KEY}`], "hang")],
    ["a frame that breaks off", () => stream([START, `event: x\ndata: ${KEY}\n`])],
    ["a content type that quotes it, and then nothing", () => stream([], "hang", { "content-type": `text/event-stream; note=${KEY}` })],
  ])("nothing of the key in it after %s", async (_name, answer) => {
    const t = tab(answer);
    t.call("1");
    await settle();
    const text = traces();
    expect(t.requests).toHaveLength(1);
    for (const part of PARTS) expect(text).not.toContain(part);
    t.close();
  });
});

describe("abort and close", () => {
  it("abort stops the request and says nothing more", async () => {
    const t = tab(() => stream([START, delta("x".repeat(500))], "hang"));
    t.call("1");
    await settle();
    const before = t.socket.sent.length;
    const signal = t.requests[0].init.signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    t.socket.say({ t: "abort", id: "2" });
    expect(signal.aborted).toBe(false);
    t.socket.say({ t: "abort", id: "1" });
    expect(signal.aborted).toBe(true);
    await settle();
    expect(t.socket.sent.length).toBe(before);
  });

  it.each([
    ["it is looked whether there is a key", 1, []],
    ["the key for the request is read", 2, [{ t: "ack", id: "1" }]],
  ])("abort while %s: no request is made", async (_name, until, said) => {
    let give!: (key: string) => void;
    let asked = 0;
    const t = tab(() => stream([START, STOP]), { getKey: () => (asked++ < until ? Promise.resolve(KEY) : new Promise<string>((r) => (give = r))) });
    await settle();
    t.call("1");
    await settle();
    t.socket.say({ t: "abort", id: "1" });
    give(KEY);
    await settle();
    t.body("1");
    await settle();
    expect(t.requests).toEqual([]);
    expect(t.socket.messages("1")).toEqual(said);
  });

  it("abort in the middle of an answer that goes on: no more frames", async () => {
    let push!: (s: string) => void;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (push = (s) => c.enqueue(bytes(s))) });
    const t = tab(() => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }));
    t.call("1");
    await settle();
    push(START + delta("x".repeat(500)));
    await settle();
    const before = t.socket.sent.length;
    expect(t.socket.messages("1").map((m) => m.t)).toEqual(["ack", "data", "data"]);
    t.socket.say({ t: "abort", id: "1" });
    push(delta("y".repeat(500)) + STOP);
    await settle();
    expect(t.socket.sent.length).toBe(before);
  });

  it("a socket that is lost stops its calls, and nothing of them goes to the next one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let go!: (r: Response) => void;
    const t = tab(() => new Promise<Response>((r) => (go = r)));
    t.call("1");
    await settle();
    t.socket.drop();
    expect((t.requests[0].init.signal as AbortSignal).aborted).toBe(true);
    vi.advanceTimersByTime(1000);
    const next = FakeSocket.all[1];
    next.open();
    go(stream([START, STOP]));
    await settle();
    expect(next.messages()).toEqual([{ t: "hello", person: PERSON, pairs: [PAIR] }]);
    t.close();
  });

  it("close() stops the calls and the socket, opens none again and calls nobody back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = tab(() => stream([START], "hang"));
    t.call("1");
    await settle();
    const states = [...t.states];
    t.close();
    expect((t.requests[0].init.signal as AbortSignal).aborted).toBe(true);
    expect(t.socket.readyState).toBe(2);
    t.socket.say({ t: "run", run: null });
    t.call("2");
    await settle(); // before the socket reports its end: then the call would be stopped anyway
    t.socket.drop(1000);
    vi.advanceTimersByTime(60_000);
    await settle();
    expect(FakeSocket.all).toHaveLength(1);
    expect(t.requests).toHaveLength(1);
    expect(t.states).toEqual(states);
    expect(t.runs).toEqual([]);
  });

  it.each(["closed", "connecting", "open"] as const)("close() inside onState(%j) leaves no socket behind and calls nobody again", async (when) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const states: RelayState[] = [];
    let armed = false;
    const t = tab(() => stream([START, STOP]), {
      onState: (s: RelayState) => {
        states.push(s);
        if (armed && s === when) t.close();
      },
    });
    armed = true;
    t.socket.drop();
    vi.advanceTimersByTime(1000);
    FakeSocket.all[1]?.open();
    await settle();
    vi.advanceTimersByTime(60_000);
    const all = ["closed", "connecting", "open"];
    expect(states.slice(2)).toEqual(all.slice(0, all.indexOf(when) + 1));
    expect(FakeSocket.all.filter((s) => s.readyState < 2)).toEqual([]);
    expect(FakeSocket.all).toHaveLength(when === "open" ? 2 : 1);
  });

  it("a getKey that never settles gives its place back: when the call is aborted, and after 4 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let stuck = false;
    const t = tab(() => stream([START, STOP]), { getKey: () => (stuck ? new Promise<string>(() => {}) : Promise.resolve(KEY)) });
    await settle();
    stuck = true;
    for (let i = 1; i <= 6; i++) t.call(`${i}`);
    await settle();
    t.call("7");
    await settle();
    expect(last(t.socket.messages("7"))).toEqual(fail("7", 429, "tab_limit"));
    t.socket.say({ t: "abort", id: "1" });
    await settle();
    t.call("8");
    await settle();
    expect(t.socket.messages("8")).toEqual([]); // not refused: it has the place of the first
    vi.advanceTimersByTime(4000);
    await settle();
    expect(t.socket.messages("1")).toEqual([]);
    for (const id of ["2", "3", "4", "5", "6", "8"]) expect(t.socket.messages(id), id).toEqual([fail(id, 401, "key_missing")]);
    stuck = false;
    t.call("9");
    vi.useRealTimers();
    expect(last(await t.finished("9"))).toEqual({ t: "end", id: "9" });
    expect(t.requests).toHaveLength(1);
  });
});

describe("the limits of one tab", () => {
  it("6 calls at once, over all sockets of the tab; a place is free again when one ends", async () => {
    const go: ((r: Response) => void)[] = [];
    const answer = () => new Promise<Response>((r) => go.push(r));
    const a = tab(answer);
    const b = tab(answer);
    for (const id of ["1", "2", "3", "4"]) a.call(id);
    for (const id of ["5", "6", "7"]) b.call(id);
    expect(b.socket.messages("7")).toEqual([fail("7", 429, "tab_limit")]); // at once
    expect(b.socket.messages("6")).toEqual([]);
    await settle();
    expect(a.requests.length + b.requests.length).toBe(6);
    go[0](stream([START, STOP]));
    await a.finished("1");
    await settle();
    b.call("8");
    await settle();
    expect(a.requests.length + b.requests.length).toBe(7);
    a.socket.say({ t: "abort", id: "2" }); // an abort gives a place back too
    await settle();
    go[1](stream([])); // the fake fetch ignores the signal: let it answer
    await settle();
    b.call("9");
    await settle();
    expect(a.requests.length + b.requests.length).toBe(8);
    a.close();
    b.close();
  });

  it("a tab that was asleep says its acks late, and the aborts that answer them give all places back", async () => {
    const t = tab(() => stream([START, STOP]));
    const ids = ["1", "2", "3", "4", "5", "6"];
    ids.forEach((id) => t.head(id)); // no body comes: our server has given these calls up
    await settle();
    expect(t.socket.messages().filter((m) => m.t === "ack").map((m) => m.id)).toEqual(ids);
    ids.forEach((id) => t.socket.say({ t: "abort", id }));
    await settle();
    ids.forEach((id) => t.call(`${id}-again`));
    for (const id of ids) expect(last(await t.finished(`${id}-again`))).toEqual({ t: "end", id: `${id}-again` });
    expect(t.requests).toHaveLength(6);
    expect(ids.flatMap((id) => t.socket.messages(id))).toHaveLength(6); // one ack each, and nothing after the abort
  });

  it("1,500 calls in 24 hours", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T08:00:00Z") });
    const t = tab(() => json(500, ""));
    for (let i = 0; i < 1500; i++) {
      if (i === 1000) vi.setSystemTime(new Date("2026-12-23T20:00:00Z"));
      t.call(`c${i}`);
      if (i % 5 === 4) await t.finished(`c${i}`);
    }
    await settle();
    expect(t.requests).toHaveLength(1500);
    t.call("more");
    expect(last(await t.finished("more"))).toEqual(fail("more", 429, "tab_limit"));
    vi.setSystemTime(new Date("2026-12-24T07:59:00Z"));
    t.call("early");
    expect(last(await t.finished("early"))).toEqual(fail("early", 429, "tab_limit"));
    vi.setSystemTime(new Date("2026-12-24T08:00:01Z")); // the first 1,000 are a day old now
    t.call("next");
    expect(last(await t.finished("next"))).toEqual(fail("next", 500, "http_500"));
    expect(t.requests).toHaveLength(1501);
  }, 20_000);
});

describe("the socket", () => {
  it("says which pairs have a key in this browser, and never the key", async () => {
    const two = { [PAIR]: PAIRS[PAIR], second: PAIRS[PAIR] };
    const t = tab(() => stream([START, STOP]), { pairs: two, getKey: async (p: string) => (p === "second" ? KEY : null) });
    await settle();
    expect(t.socket.sent).toEqual([JSON.stringify({ t: "hello", person: PERSON, pairs: ["second"] })]);
    const none = tab(() => stream([START, STOP]), { getKey: async () => Promise.reject(new Error("no store")) });
    await settle();
    expect(none.socket.sent).toEqual([JSON.stringify({ t: "hello", person: PERSON, pairs: [] })]);
  });

  it("a socket that does not open within 10 seconds is given up, and tried again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = tab(() => stream([START, STOP]));
    t.socket.drop();
    vi.advanceTimersByTime(1000);
    const slow = FakeSocket.all[1];
    vi.advanceTimersByTime(9999);
    expect(slow.readyState).toBe(0);
    vi.advanceTimersByTime(1);
    expect(slow.readyState).toBe(2);
    expect(t.states.at(-1)).toBe("closed");
    slow.drop(); // its own end comes later, and does not count twice
    vi.advanceTimersByTime(2000);
    expect(FakeSocket.all).toHaveLength(3);
    FakeSocket.all[2].open(); // one that opens in time stays
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all[2].readyState).toBe(1);
    expect(t.states.slice(2)).toEqual(["closed", "connecting", "closed", "connecting", "open"]);
    t.close();
  });

  it("a server that takes the socket and closes it at once is not asked every second", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = tab(() => stream([START, STOP]));
    for (const wait of [1000, 2000, 4000, 8000, 8000]) {
      const n = FakeSocket.all.length;
      FakeSocket.all[n - 1].drop();
      vi.advanceTimersByTime(wait - 1);
      expect(FakeSocket.all).toHaveLength(n);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(n + 1);
      FakeSocket.all[n].open();
      vi.advanceTimersByTime(4999); // not long enough to count as well
    }
    t.close();
  });

  it("opens again after 1, 2, 4, then 8 seconds, and after 1 second again once it was open for 5", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = tab(() => stream([START, STOP]));
    expect(t.socket.url).toBe("wss://panel.test/api/relay");
    expect(t.states).toEqual(["connecting", "open"]);
    let n = 1;
    for (const wait of [1000, 2000, 4000, 8000, 8000, 8000]) {
      FakeSocket.all[n - 1].drop();
      expect(t.states.at(-1)).toBe("closed");
      vi.advanceTimersByTime(wait - 1);
      expect(FakeSocket.all).toHaveLength(n);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(++n);
      expect(t.states.at(-1)).toBe("connecting");
    }
    FakeSocket.all[n - 1].open();
    vi.advanceTimersByTime(5000);
    FakeSocket.all[n - 1].drop();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(n + 1);
    t.close();
  });

  it.each([4401, 4403])("the code %i means refused, and ends it", (code) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const t = tab(() => stream([START, STOP]));
    t.socket.drop(code);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(t.states).toEqual(["connecting", "open", "refused"]);
  });

  it("a browser that will not make the socket is a closed one, tried again", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const states: RelayState[] = [];
    let tries = 0;
    const Refusing = class {
      constructor() {
        tries++;
        throw new Error("SecurityError");
      }
    } as unknown as typeof WebSocket;
    const made = connectRelay({ url: "ws://panel.test", getKey: async () => KEY, onState: (s) => states.push(s), WebSocketImpl: Refusing });
    expect(states).toEqual(["connecting", "closed"]);
    vi.advanceTimersByTime(1000);
    expect(tries).toBe(2);
    made.close();
    vi.advanceTimersByTime(60_000);
    expect(tries).toBe(2);
  });

  it("counts the calls that went to the provider", async () => {
    const t = tab(() => stream([START, STOP]));
    t.call("1");
    await t.finished("1");
    t.call("2", { pair: "constructor" });
    await t.finished("2");
    t.call("3");
    await t.finished("3");
    expect(t.counted).toEqual([[{ calls: 1 }], [{ calls: 2 }]]); // the number, and nothing else
  });
});
