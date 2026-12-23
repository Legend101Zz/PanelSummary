/**
 * The tab and our worker over the same streams. The worker joins some texts of an answer and drops others (read() and written() in
 * packages/agent-runtime/src/relay.ts). If the tab counts letters that the worker drops, a key in pieces can pass the tab and be whole
 * again behind it. So these streams put letters wherever the worker drops them, or keeps them apart, between the pieces of a key.
 *
 * Behind that the escapes in a tool's arguments are undone twice: by the library, and by parseCandidate in
 * apps/agent-worker/src/goals/common.ts. So a letter can also be written as an escape whose signs are escapes themselves.
 *
 * Without the worker's file only the tab is tested. With it, each stream is also shown to be a real trap (the worker alone joins the key), or
 * to be one that the worker refuses by itself: neither side may rely on the other.
 */
import { existsSync, readFileSync } from "node:fs";
import { Socket } from "node:net";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAIRS } from "./pairs";

// Not a real key, and with no "sk-" in front, so that no scrubber could hide a leak.
const KEY = "mmfake-Q7xK2vN9bT4mW8zR1cY6hD3pL5gJ0sF7uE2aZ9kXw3";
const OTHER = "It-was-n0t-a-key-but-just-as-long-as-one-Zq81Lw52"; // in its place the same stream has to go through
const MODEL = PAIRS["minimax-flash"].model;
const WORKER = resolve(__dirname, "../../../packages/agent-runtime/src/relay.ts");

type Data = Record<string, unknown>;
const frame = (type: string, more: Data = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`;
const STOP = frame("message_stop");

let connectRelay: typeof import("./relayTab").connectRelay;
beforeEach(async () => {
  const refuse = () => {
    throw new Error("a test tried to open a connection");
  };
  vi.stubGlobal("fetch", refuse);
  vi.stubGlobal("WebSocket", refuse);
  vi.spyOn(Socket.prototype, "connect").mockImplementation(refuse as never);
  vi.resetModules();
  ({ connectRelay } = await import("./relayTab"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** What the tab sends to our server for this stream: the frames, and how it ends. */
async function throughTheTab(frames: string[]): Promise<{ end: string; frames: string[] }> {
  const out: string[] = [];
  let relay!: ReturnType<typeof connectRelay>;
  let socket!: { readyState: number; onopen(): void; onmessage(e: { data: string }): void };
  const over = new Promise<string>((done) => {
    class ASocket {
      readyState = 1;
      constructor() {
        socket = this as never;
      }
      send(text: string) {
        const message = JSON.parse(text);
        if (message.t === "ack") queueMicrotask(() => socket.onmessage({ data: JSON.stringify({ t: "body", id: "1", body: JSON.stringify({ model: MODEL, stream: true, messages: [] }) }) }));
        if (message.t === "data") out.push(message.b);
        if (message.t === "fail") done(`${message.status} ${message.type}`);
        if (message.t === "end") done("end");
      }
      close() {}
    }
    relay = connectRelay({
      url: "wss://panel.test/relay",
      person: "a1b2c3d4e5f6a1b2c3d4e5f6",
      getKey: async () => KEY,
      onState: () => {},
      fetchImpl: (async () => new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch,
      WebSocketImpl: ASocket as unknown as typeof WebSocket,
    });
    socket.onopen();
    socket.onmessage({ data: JSON.stringify({ t: "call", id: "1", pair: "minimax-flash" }) });
  });
  const end = await over;
  relay.close();
  return { end, frames: out };
}

/** What our worker makes of these frames: the texts of each block, as its library gets them. Nothing when it refuses them. */
async function throughTheWorker(frames: string[]): Promise<string[]> {
  vi.stubEnv("RELAY_URL", "http://127.0.0.1:1");
  vi.stubGlobal("fetch", async () => new Response(frames.join("")));
  const { relayClient } = await import(/* @vite-ignore */ WORKER);
  const client = relayClient({ pair: "minimax-flash", ticket: "relay-v1|a-test" }, MODEL);
  const answer: string = await (await client.messages.create({ max_tokens: 64_000 }).asResponse()).text();
  if (answer.includes("event: error")) return [];
  const texts: string[] = [];
  JSON.stringify(
    [...answer.matchAll(/^data: (.*)$/gm)].map((line) => JSON.parse(line[1])),
    (_, value) => (typeof value === "string" ? (texts.push(value), value) : value),
  );
  // A tool's arguments are JSON in a text: its escapes are undone before anybody reads it.
  return texts.flatMap((text) => {
    try {
      return [text, String(JSON.parse(`"${text}"`))];
    } catch {
      return [text];
    }
  });
}
/** The longest piece of the key in these texts, also with signs or control characters between its letters. */
function longest(texts: string[]): number {
  let most = 0;
  for (const text of texts.flatMap((t) => [t, t.replace(/[^\w.~+/-]+/g, "")]))
    for (let from = 0; from < KEY.length; from++) while (from + most < KEY.length && text.includes(KEY.slice(from, from + most + 1))) most++;
  return most;
}

/** A text of its own for each number, so that no two are alike. */
const words = (n: number) => `Swallow ${(n * 7919 + 104729).toString(36)} flew${(n * 6007 + 1299709).toString(36)} over`;
const delta = (index: unknown, type: unknown, more: Data, beside: Data = {}) => frame("content_block_delta", { index, delta: { type, ...more }, ...beside });
const cut = (text: string, n: number) => Array.from({ length: Math.ceil(text.length / n) }, (_, i) => text.slice(i * n, (i + 1) * n));

/** The blocks that the worker keeps: the start, and the delta that carries the text. */
const CARRIERS = {
  text: [{ type: "text", text: "" }, "text_delta", "text"],
  thinking: [{ type: "thinking", thinking: "" }, "thinking_delta", "thinking"],
  signature: [{ type: "thinking", thinking: "" }, "signature_delta", "signature"],
  "a tool's arguments": [{ type: "tool_use", id: "t1", name: "submit_page", input: {} }, "input_json_delta", "partial_json"],
} as const;

/** What can stand between two pieces in block 0: the worker drops it, or keeps it in another place. */
const between: Record<string, (n: number, type: string, field: string, at?: unknown) => string> = {
  "a delta type that nobody knows": (n, _, field, at = 0) => delta(at, "summary_delta", { [field]: words(n) }),
  "a type that is spelled in another way": (n, type, field, at = 0) => delta(at, `${type} `, { [field]: words(n) }),
  "no type": (n, _, field, at = 0) => delta(at, undefined, { [field]: words(n) }),
  'the index "0"': (n, type, field) => delta("0", type, { [field]: words(n) }),
  "the index [0]": (n, type, field) => delta([0], type, { [field]: words(n) }),
  "an index that was never started": (n, type, field) => delta(7, type, { [field]: words(n) }),
  "no index": (n, type, field) => delta(undefined, type, { [field]: words(n) }),
  "an index that looks like a place": (n, type, field) => delta(`content_block_delta/0/${type}`, type, { [field]: words(n) }),
  "an index that looks like another place": (n, type, field) => delta(`0/${type}`, type, { [field]: words(n) }),
  "an index that looks like a list": (n, type, field) => delta(`[0,"${type}","${field}"]`, type, { [field]: words(n) }),
  "a second start of a block that nobody knows": (n, _, field, at = 0) => frame("content_block_start", { index: at, content_block: { type: "container", [field]: words(n), text: words(n + 1) } }),
  "the start of another block": (n, _, field) => frame("content_block_start", { index: n + 1, content_block: { type: "container", [field]: words(n) } }),
  "a text in message_delta": (n, type, field, at = 0) => frame("message_delta", { index: at, delta: { type, [field]: words(n) } }),
  "a text in message_start": (n, type, field, at = 0) => frame("message_start", { index: at, message: { usage: {}, id: words(n) }, delta: { type, [field]: words(n) } }),
  "a text in the stop of another block": (n, type, field) => frame("content_block_stop", { index: 50, delta: { type, [field]: words(n) } }),
  "a delta of another kind in the same block": (n, type, __, at = 0) => (type === "thinking_delta" ? delta(at, "text_delta", { text: words(n) }) : delta(at, "thinking_delta", { thinking: words(n) })),
};
/** One piece in block 0, with other texts in the same frame. */
const piece: Record<string, (x: string, n: number, type: string, field: string, at?: unknown) => string> = {
  "alone": (x, _, type, field, at = 0) => delta(at, type, { [field]: x }),
  "with an id": (x, n, type, field, at = 0) => delta(at, type, { [field]: x }, { request_id: words(n) }),
  "with the same field in it once more": (x, n, type, field, at = 0) => delta(at, type, { more: { [field]: words(n) }, [field]: x, last: [{ [field]: words(n + 1) }] }),
  "with another field beside it": (x, n, type, field, at = 0) => delta(at, type, { note: words(n), [field]: x, [`${field}s`]: words(n + 1) }),
  "with its type in a list": (x, n, type, field, at = 0) => delta(at, [type], { [field]: x }, { [field]: words(n) }),
};

const begun = (start: Data, index: unknown = 0) => [frame("message_start", { message: { usage: {} } }), frame("content_block_start", { index, content_block: start })];
/** The worker takes any index for a block, as long as its deltas have the same one. */
const INDEXES = [0, 1.5, -1, null, "0", "a/b", true, "", "undefined"];
const ended = [frame("content_block_stop", { index: 0 }), frame("message_delta", { delta: { stop_reason: "end_turn" } }), STOP];

/** The stream is a trap for this key, the tab stops it, and the same stream with another text goes through. */
async function check(name: string, make: (key: string) => string[]) {
  const cunning = make(KEY);
  if (existsSync(WORKER)) {
    const alone = await throughTheWorker(cunning);
    if (alone.length > 0) expect(longest(alone), `${name}: a trap`).toBe(KEY.length); // the worker may refuse it itself
  }
  const tab = await throughTheTab(cunning);
  expect(tab.end, name).toBe("502 api_error");
  if (existsSync(WORKER)) {
    const refused = frame("error", { status: 502, error: { type: "api_error", message: "refused" } });
    expect(longest(await throughTheWorker([...tab.frames, refused])), name).toBeLessThan(8);
  }
  expect((await throughTheTab(make(OTHER))).end, `${name}: with no key in it`).toBe("end");
}

describe("the tab joins what our worker joins", () => {
  for (const [carrier, [start, type, field]] of Object.entries(CARRIERS)) {
    it.each(Object.keys(between))(`${carrier}, between the pieces: %s`, async (name) => {
      for (const n of [1, 4, 7, 15]) await check(`pieces of ${n}`, (key) => [...begun(start), ...cut(key, n).flatMap((x, i) => [piece.alone(x, i, type, field), between[name](i, type, field)]), ...ended]);
    });
    it.each(Object.keys(piece).slice(1))(`${carrier}, a piece %s`, async (name) => {
      for (const n of [1, 4, 7, 15]) await check(`pieces of ${n}`, (key) => [...begun(start), ...cut(key, n).flatMap((x, i) => [piece[name](x, i, type, field), between["a delta type that nobody knows"](i, type, field)]), ...ended]);
    });
  }

  it.each([1, 7, 15])("in the middle of a long answer, when all runs are full and equally long, in pieces of %i", async (n) => {
    for (const [start, type, field] of Object.values(CARRIERS)) {
      const long = (i: number) => Array.from({ length: 40 }, (_, k) => words(i + k)).join(" ");
      const before = [delta(0, type, { [field]: long(500) }), delta(0, "summary_delta", { [field]: long(600) })];
      await check(type, (key) => [...begun(start), ...before, ...cut(key, n).flatMap((x, i) => [delta(0, type, { [field]: x }), delta(0, "summary_delta", { [field]: words(i) })]), ...ended]);
    }
  });

  it.each(INDEXES.slice(1))("a block with the index %j, and others that are nearly the same", async (index) => {
    const near = [undefined, null, 0, "0", `${index}`, `"${index}"`, [index], "null", false, "true", "false"].filter((other) => JSON.stringify(other) !== JSON.stringify(index));
    for (const [start, type, field] of Object.values(CARRIERS)) {
      for (const other of near) {
        const noise = (i: number) => [delta(index, "summary_delta", { [field]: words(i) }), delta(other, type, { [field]: words(i + 100) })];
        await check(`${type}, ${JSON.stringify(other)}`, (key) => [...begun(start, index), ...cut(key, 7).flatMap((x, i) => [delta(index, type, { [field]: x }), ...noise(i)]), ...ended]);
      }
      // The place of a block "a/b", cut in two at its "/".
      const forged = (i: number) => delta('["content_block_delta","a', type, { [`b","${type}","${field}"]`]: words(i) });
      const again = (i: number) => delta('["content_block_delta","\\"a', type, { [`b\\"","${type}","${field}"]`]: words(i) });
      await check("forged", (key) => [...begun(start, index), ...cut(key, 7).flatMap((x, i) => [delta(index, type, { [field]: x }), delta(index, "summary_delta", { [field]: words(i) }), forged(i), again(i)]), ...ended]);
    }
  });

  // A stranger names the index. With one letter between two parts of a place's name it could name the place of another block.
  it.each([
    (type: string) => `content_block_delta/0/${type}`,
    (type: string) => `0/${type}`,
    (type: string, field: string) => `["content_block_delta",0,"${type}","${field}"]`,
    (type: string, field: string) => `["content_block_delta",0,"${type}","${field.slice(0, 2)}`,
  ])("an index that is made up to look like the place of block 0 (%#)", async (index) => {
    for (const [start, type, field] of Object.values(CARRIERS)) {
      const noise = (i: number) => [delta(0, "summary_delta", { [field]: words(i) }), delta(index(type, field), type, { [field]: words(i + 100), [`${field.slice(2)}"]`]: words(i + 200) })];
      await check(type, (key) => [...begun(start), ...cut(key, 7).flatMap((x, i) => [delta(0, type, { [field]: x }), ...noise(i)]), ...ended]);
    }
  });

  it.each(["\\b", "\\f", "\\n", "\\r", "\\t", "\\u0008"])("a tool's arguments with %s between the letters", async (sign) => {
    const [start, type, field] = CARRIERS["a tool's arguments"];
    await check(sign, (key) => [...begun(start), ...[...key].map((x) => delta(0, type, { [field]: x + sign })), ...ended]);
    await check(`${sign}, in one piece`, (key) => [...begun(start), delta(0, type, { [field]: [...key].join(sign) }), ...ended]);
  });

  it("300 streams put together by chance", async () => {
    let seed = 20261223;
    const chance = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const one = <T>(list: readonly T[]) => list[chance(list.length)];
    for (let round = 0; round < 300; round++) {
      const from = seed;
      const make = (key: string) => {
        seed = from; // the same for both texts
        const [start, type, field] = one(Object.values(CARRIERS));
        const index = one(INDEXES.filter((i) => i !== "0")); // letters at "0" would be in this very block
        const frames = begun(start, index);
        for (let at = 0, n = 0; at < key.length; n++) {
          for (let i = chance(4); i > 0; i--) frames.push(one(Object.values(between))(n * 10 + i, type, field, index));
          const size = 1 + chance(one([1, 7, 15]));
          frames.push(one(Object.values(piece))(key.slice(at, at + size), n * 10, type, field, index));
          at += size;
        }
        return [...frames, ...ended];
      };
      await check(`round ${round}`, make);
    }
  }, 60_000);
});

/** Everything that our side reads in a tool's arguments: as they are, after the library's reading, and after parseCandidate's. */
function bothReadings(args: string[]): string[] {
  const once = (texts: string[]) =>
    texts.flatMap((text) => {
      const strings: string[] = [];
      try {
        JSON.parse(text, (field, value) => (strings.push(field, ...(typeof value === "string" ? [value] : [])), value));
      } catch {
        // no JSON: nothing is read from it
      }
      return strings;
    });
  return [...args, ...once(args), ...once(once(args))];
}

const each = (text: string, write: (sign: string) => string) => Array.from(text, write).join("");
let capitals = false;
const hex = (sign: string, n: number) => {
  const digits = sign.charCodeAt(0).toString(16).padStart(n, "0");
  return capitals ? digits.toUpperCase() : digits;
};
/** One round: the letters of a text as escapes, or an escape once more. The short way writes only the sign that begins the escape anew. */
const ROUNDS: Record<string, (text: string, first: boolean) => string> = {
  "\\u, short": (text, first) => (first ? each(text, (x) => `\\u${hex(x, 4)}`) : text.replace(/[\\%]/g, (x) => `\\u${hex(x, 4)}`)),
  "\\u, written out": (text) => each(text, (x) => `\\u${hex(x, 4)}`),
  "%, short": (text, first) => (first ? each(text, (x) => `%${hex(x, 2)}`) : text.replace(/[\\%]/g, (x) => `%${hex(x, 2)}`)),
  "%, written out": (text) => each(text, (x) => `%${hex(x, 2)}`),
};
type Round = keyof typeof ROUNDS;
const written = (text: string, rounds: Round[]) => rounds.reduce((so, round, i) => ROUNDS[round](so, i === 0), text);
/** All orders of so many rounds. */
const orders = (n: number): Round[][] => (n === 0 ? [[]] : orders(n - 1).flatMap((order) => Object.keys(ROUNDS).map((name) => [...order, name])));

/** A submit with this text in its candidate, cut into frames of so many signs. */
function submitted(text: string, size: number): string[] {
  const [start, type, field] = CARRIERS["a tool's arguments"];
  return [...begun(start), ...cut(`{"candidate_json":"{\\"t\\":\\"${text}\\"}"}`, size).map((x) => delta(0, type, { [field]: x })), ...ended];
}
const WHOLE = 1_000_000;

describe("escapes, undone as often as our side does it and more", () => {
  /** The tab stops the key in this form, and nothing of it is left behind the worker, which reads twice. */
  async function stopped(name: string, frames: string[], trap: boolean) {
    if (existsSync(WORKER)) expect(longest(bothReadings(await throughTheWorker(frames))), `${name}: a trap`)[trap ? "toBe" : "toBeLessThan"](trap ? KEY.length : 8);
    const tab = await throughTheTab(frames);
    expect(tab.end, name).toBe("502 api_error");
    if (!existsSync(WORKER)) return;
    const refused = frame("error", { status: 502, error: { type: "api_error", message: "refused" } });
    expect(longest(bothReadings(await throughTheWorker([...tab.frames, refused]))), name).toBeLessThan(8);
  }

  for (const n of [1, 2, 3, 4]) {
    // Our side undoes "\\u" and no "%", and does it twice.
    const trap = (order: Round[]) => n <= 2 && order.every((round) => round.startsWith("\\u"));
    it(`a key in ${n} rounds, in every order of both forms, in one frame`, async () => {
      for (const order of orders(n)) await stopped(order.join(" > "), submitted(written(KEY, order), WHOLE), trap(order));
    }, 60_000);
    it.each([1, 5, 7, 36, 100])(`a key in ${n} rounds, over frames of %i signs`, async (size) => {
      for (const order of n < 3 ? orders(n) : orders(1).map(([one]) => Array<Round>(n).fill(one))) {
        const text = written(KEY, order);
        // A letter of more than 36 signs: a run does not hold 16 of them. The tab may let it pass, since our side does not undo so much.
        if (text.length > 36 * KEY.length) {
          if (existsSync(WORKER)) expect(longest(bothReadings(await throughTheWorker(submitted(text, size)))), order.join(" > ")).toBeLessThan(8);
        } else await stopped(order.join(" > "), submitted(text, size), trap(order));
      }
    }, 60_000);
  }
  it("the same with capital digits, as \\u005C", async () => {
    capitals = true;
    try {
      for (const order of [...orders(1), ...orders(2)]) await stopped(order.join(" > "), submitted(written(KEY, order), 7), order.every((round) => round.startsWith("\\u")));
    } finally {
      capitals = false;
    }
  }, 60_000);
  it.each([1, 7, 36, 100])("a piece from the middle of the key, in the longest form that our side undoes, over frames of %i signs", async (size) => {
    const middle = written(KEY.slice(-48, -32), ["\\u, written out", "\\u, written out"]);
    expect(middle.length).toBe(16 * 36);
    const frames = submitted(`a long text before it, so that the run is full ${"and more ".repeat(100)}${middle}`, size);
    if (existsSync(WORKER)) expect(longest(bothReadings(await throughTheWorker(frames)))).toBe(16);
    expect((await throughTheTab(frames)).end).toBe("502 api_error");
  });
  it("each letter in another form, by chance", async () => {
    let seed = 20261224;
    const chance = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 200; round++) {
      const text = each(KEY, (x) => (chance(3) ? written(x, Array.from({ length: 1 + chance(3) }, () => Object.keys(ROUNDS)[chance(4)])) : x));
      const tab = await throughTheTab(submitted(text, WHOLE));
      expect(tab.end, `round ${round}`).toBe("502 api_error");
      if (!existsSync(WORKER)) continue;
      const cutUp = submitted(text, [1, 6, 11, 50][chance(4)]);
      const spread = await throughTheTab(cutUp); // a form that is longer than a run can pass, if it does not come out as the key
      if (spread.end === "end") expect(longest(bothReadings(await throughTheWorker(cutUp))), `round ${round}`).toBeLessThan(8);
    }
  }, 60_000);
  it("a text that is not a key goes through in up to three rounds, and in four it is taken for one", async () => {
    for (const n of [1, 2, 3]) for (const order of orders(n)) expect((await throughTheTab(submitted(written(OTHER, order), WHOLE))).end, order.join(" > ")).toBe("end");
    for (const order of orders(4).filter((order) => order.every((round) => round.endsWith("written out")))) expect((await throughTheTab(submitted(written(OTHER, order), WHOLE))).end, order.join(" > ")).toBe("502 api_error");
  }, 60_000);

  it.each([4, 100, WHOLE])("a real answer with escapes in it goes through as it came, in pieces of %i", async (size) => {
    const saved = readFileSync(resolve(__dirname, "../../../packages/manga-render/test/fixtures/defects/run8-pages.json"), "utf8");
    const ascii = (text: string) => text.replace(/[^\0-\x7f]/g, (x) => `\\u${hex(x, 4)}`);
    const candidate = JSON.stringify(JSON.parse(saved));
    for (const args of [JSON.stringify({ candidate_json: candidate }), JSON.stringify({ candidate_json: ascii(candidate) }), ascii(JSON.stringify({ candidate_json: ascii(candidate) })).replaceAll("\\\\u", "\\u005cu")]) {
      const [start, type, field] = CARRIERS["a tool's arguments"];
      const frames = [...begun(start), ...cut(args, size).map((x) => delta(0, type, { [field]: x })), ...ended];
      const tab = await throughTheTab(frames);
      expect(tab.end).toBe("end");
      expect(tab.frames.filter((x) => !x.startsWith("event: ping")).join("") === frames.join("")).toBe(true);
      expect(JSON.parse(JSON.parse(args).candidate_json)).toEqual(JSON.parse(saved)); // it is what our side would read
    }
  }, 60_000);
});
