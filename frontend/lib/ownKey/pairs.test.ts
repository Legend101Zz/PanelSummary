import { describe, expect, it } from "vitest";
import { PAIRS, usableKey } from "./pairs";

const KEY = "mmfake-Q7xK2vN9bT4mW8zR1cY6hD3pL5gJ0sF7uE2aZ9kXw3";

/** What the browser itself keeps of the last text that a regular expression matched. Every script of the page can read it. */
const traces = () => ["input", "$_", "lastMatch", "lastParen", "leftContext", "rightContext", ...Array.from({ length: 9 }, (_, i) => `$${i + 1}`)].map((name) => (RegExp as unknown as Record<string, string>)[name]).join("\n");

describe("the fixed pairs", () => {
  it("is MiniMax with the model every live manga is drawn with, and nothing else", () => {
    expect(Object.keys(PAIRS)).toEqual(["minimax-flash"]);
    const { auth, ...rest } = PAIRS["minimax-flash"];
    expect(rest).toEqual({
      provider: "MiniMax",
      label: "MiniMax M3.1 Flash",
      model: "MiniMax-M3.1-Flash-Preview",
      url: "https://api.minimax.io/anthropic/v1/messages",
    });
    // MiniMax allows a web page these two headers only: Authorization, and the Content-Type that every request has.
    expect(auth(KEY)).toEqual({ authorization: `Bearer ${KEY}` });
  });

  it("can't be changed by other code on the page", () => {
    expect(Object.isFrozen(PAIRS)).toBe(true);
    expect(() => ((PAIRS as Record<string, unknown>).other = {})).toThrow(TypeError);
    expect(() => ((PAIRS["minimax-flash"] as { url: string }).url = "https://evil.test")).toThrow(TypeError);
    expect(() => ((PAIRS["minimax-flash"] as { auth: unknown }).auth = () => ({}))).toThrow(TypeError);
  });
});

describe("usableKey", () => {
  it("leaves nothing of the key where another script of the page could read it", () => {
    /mm(fake)/.test(`before ${KEY} after`);
    expect(traces()).toContain(KEY); // so the look is right
    for (const text of [KEY, ` ${KEY}\n`, `Bearer ${KEY}`, KEY.slice(0, 15)]) {
      /mm(fake)/.test(`before ${KEY} after`);
      usableKey(text);
      const kept = traces();
      expect(kept.trim(), text).toBe("");
    }
  });

  it("takes the space around a pasted key away", () => {
    expect(usableKey(KEY)).toBe(KEY);
    expect(usableKey(` \t${KEY}\r\n`)).toBe(KEY);
    expect(usableKey("eyJhbGciOiJSUzI1NiJ9.eyJhIjoiYiJ9.c2ln-_~+/==")).toBe("eyJhbGciOiJSUzI1NiJ9.eyJhIjoiYiJ9.c2ln-_~+/==");
  });
  it.each<[string, unknown]>([
    ["nothing", null], ["undefined", undefined], ["an empty text", ""], ["spaces", "    "], ["an object", { toString: () => KEY }], ["a list", [KEY]],
    ["too short to be a key", KEY.slice(0, 15)], ["with Bearer in front", `Bearer ${KEY}`], ["two lines", `${KEY}\n${KEY}`],
    ["a letter that no header takes", `${KEY}é`], ["a header of its own", `${KEY}\r\nx-a: b`], ["dots of a masked key", `mmfake-…${KEY.slice(-12)}`],
  ])("refuses %s", (_name, value) => expect(usableKey(value)).toBeNull());
});
