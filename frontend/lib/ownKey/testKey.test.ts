import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testKey } from "./testKey";

const KEY = "mmfake-Q7xK2vN9bT4mW8zR1cY6hD3pL5gJ0sF7uE2aZ9kXw3";
const PAIR = "minimax-flash";
const ANSWER = { id: "m", type: "message", role: "assistant", content: [{ type: "text", text: "Hello" }], stop_reason: "max_tokens", usage: { input_tokens: 9, output_tokens: 16 } };
const refusal = (type: string, message: string) => ({ type: "error", error: { type, message } });
const json = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

/** What the browser itself keeps of the last text that a regular expression matched. Every script of the page can read it. */
const traces = () => ["input", "$_", "lastMatch", "lastParen", "leftContext", "rightContext", ...Array.from({ length: 9 }, (_, i) => `$${i + 1}`)].map((name) => (RegExp as unknown as Record<string, string>)[name]).join("\n");

const provider = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const connect = vi.fn(() => {
  throw new Error("a test tried to open a connection");
});
beforeEach(() => {
  // The test is the provider, and no socket of Node may connect.
  provider.mockReset();
  vi.stubGlobal("fetch", provider);
  vi.spyOn(Socket.prototype, "connect").mockImplementation(connect as never);
});
afterEach(() => {
  vi.useRealTimers();
  expect(connect).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("testKey", () => {
  it.each<[string, () => Response]>([
    ["an answer", () => json(200, ANSWER)],
    ["a refusal that quotes the key", () => json(401, refusal("authentication_error", `no credit for ${KEY}`))],
    ["a 200 that quotes it", () => json(200, `usage limit ${KEY}`)],
  ])("leaves nothing of the key where another script of the page could read it: %s", async (_name, answer) => {
    let during = "";
    provider.mockImplementation(async () => ((during = traces()), answer()));
    await testKey(PAIR, KEY);
    const after = traces();
    for (const text of [during, after]) expect(text).not.toContain(KEY.slice(-8));
  });

  it("makes one short request, only to the pair's own address", async () => {
    provider.mockResolvedValue(json(200, ANSWER));
    expect(await testKey(PAIR, ` ${KEY}\n`)).toBe("works");
    expect(provider).toHaveBeenCalledTimes(1);
    const [url, { signal, body, ...rest }] = provider.mock.calls[0];
    expect(url).toBe("https://api.minimax.io/anthropic/v1/messages");
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(rest).toEqual({
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
    expect(JSON.parse(body as string)).toMatchObject({ model: "MiniMax-M3.1-Flash-Preview", max_tokens: 16, thinking: { type: "adaptive" }, messages: [{ role: "user" }] });
  });

  it.each<[string, () => Response | Promise<Response>, string]>([
    ["an answer", () => json(200, ANSWER), "works"],
    ["an answer that only had room to think", () => json(200, { ...ANSWER, content: [] }), "works"],
    ["401", () => json(401, refusal("authentication_error", "login fail")), "wrong"],
    ["401 with no text", () => json(401, ""), "wrong"],
    ["403", () => json(403, refusal("permission_error", "no")), "wrong"],
    ["403 from a firewall", () => json(403, "<h1>Blocked</h1>"), "unreachable"],
    ["a limit with another status", () => json(503, refusal("rate_limit_error", "slow down")), "limit"],
    ["no capacity", () => json(529, refusal("overloaded_error", "insufficient capacity")), "unreachable"],
    ["a wrong key said with another status", () => json(400, refusal("authentication_error", "no")), "wrong"],
    ["402", () => json(402, ""), "no-credit"],
    ["no credit", () => json(500, refusal("api_error", "insufficient balance (1008)")), "no-credit"],
    ["a plan at its limit", () => json(429, refusal("rate_limit_error", "Token Plan usage limit reached: Upgrade your Token Plan or purchase Credits for more usage. (2056)")), "limit"],
    ["429 with no text", () => json(429, ""), "limit"],
    ["529", () => json(529, refusal("overloaded_error", "busy")), "unreachable"],
    ["500", () => json(500, "oops"), "unreachable"],
    ["400", () => json(400, refusal("invalid_request_error", "max_tokens")), "unreachable"],
    ["404", () => json(404, ""), "unreachable"],
    ["204", () => new Response(null, { status: 204 }), "unreachable"],
    ["a 200 with an error in it", () => json(200, refusal("authentication_error", "no")), "wrong"],
    ["a 200 page of a hotel's network", () => json(200, "<h1>Welcome! Your credit card, please.</h1>"), "unreachable"],
    ["a 200 in MiniMax's own form: no credit", () => json(200, { base_resp: { status_code: 1008, status_msg: "insufficient balance" } }), "no-credit"],
    ["a 200 with {}", () => json(200, {}), "unreachable"],
    ["a 200 with null", () => json(200, "null"), "unreachable"],
    ["a 200 that is only shaped like an answer", () => json(200, { type: "message", role: "assistant", content: [] }), "unreachable"],
    ["a 200 with somebody else's message", () => json(200, { type: "message", role: "user", content: [{ type: "text", text: KEY }] }), "unreachable"],
    ["a 200 cut off", () => json(200, JSON.stringify(ANSWER).slice(0, -20)), "unreachable"],
    ["no connection", () => Promise.reject(new TypeError(`fetch failed for Bearer ${KEY}`)), "unreachable"],
    ["a body that breaks", () => new Response(new ReadableStream({ pull: (c) => c.error(new Error(KEY)) }), { status: 200 }), "unreachable"],
  ])("%s", async (_name, answer, word) => {
    provider.mockImplementation(async () => answer());
    expect(await testKey(PAIR, KEY)).toBe(word);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it.each(["", "   ", `Bearer ${KEY}`, `${KEY}é`, "short"])("says that %j is wrong without asking anybody", async (key) => {
    expect(await testKey(PAIR, key)).toBe("wrong");
    expect(provider).not.toHaveBeenCalled();
  });

  it("gives up after 30 seconds, also when the answer has begun", async () => {
    // AbortSignal.timeout runs on a clock that fake timers don't reach, so the test ends the time itself.
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("time", "TimeoutError")));
    provider.mockImplementation((_url, { signal }) => (signal!.aborted ? Promise.reject(signal!.reason) : new Promise(() => {})));
    expect(await testKey(PAIR, KEY)).toBe("unreachable");
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(provider).toHaveBeenCalledTimes(1);
  });
});
