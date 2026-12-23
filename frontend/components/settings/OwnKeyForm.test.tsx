import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetKeys } from "@/lib/forgetKey";
import { MeContext } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { Button, Notice } from "@/components/ui";
import { KeyOfPair, OwnKeyForm } from "./OwnKeyForm";
import { LetGo, RemoveKey } from "./RemoveKey";

// The key of one pair, on a stage, with the real test of a key: this file is the provider, and nothing may reach the network.
const KEY = "mmfake-Q7xK2vN9bT4mW8zR1cY6hD3pL5gJ0sF7uE2aZ9kXw3";
const OTHER = "mmfake-Z1yX3wV5uT7sR9qP2oN4mL6kJ8iH0gF1eD3cB5aA7";
const ME = "u1";

/** The key store of this browser, and what it did, in order. */
const store = vi.hoisted(() => ({
  keys: new Map<string, { key: string; tested: string | null }>(),
  did: [] as string[],
  /** What the next saves do: all is well, nothing is saved, or it is saved and the browser says so too late. */
  saving: "good" as "good" | "fails" | "late",
  usable: true,
  removable: true,
  before: {} as Record<string, (() => void) | undefined>,
}));
vi.mock("@/lib/ownKey/keyStore", () => {
  const no = () => new Error("This browser can't keep a key.");
  const begin = async (what: string) => {
    if (!store.usable) throw no();
    store.did.push(what);
    store.before[what]?.();
  };
  return {
    keyState: async (user: string, pair: string) => {
      await begin("look");
      const s = store.keys.get(`${user} ${pair}`);
      return { saved: !!s, tested_at: s?.tested ?? null };
    },
    readKey: async (user: string, pair: string) => (await begin("read"), store.keys.get(`${user} ${pair}`)?.key ?? null),
    saveKey: async (user: string, pair: string, key: string) => {
      await begin("save");
      if (store.saving !== "fails") store.keys.set(`${user} ${pair}`, { key, tested: null });
      if (store.saving !== "good") throw no();
    },
    markTested: async (user: string, pair: string, at: string) => {
      await begin("mark");
      const s = store.keys.get(`${user} ${pair}`);
      if (s) s.tested = at;
    },
    removeKeys: async () => {
      await begin("remove");
      if (!store.removable) throw no();
      store.keys.clear();
    },
  };
});
/** Our own server, asked who is signed in here: an account id, null for nobody, or "silent". `asked`: how often. */
const site = vi.hoisted(() => ({ here: (): string | null | Promise<string | null> => "u1", asked: 0, refresh: 0, letGo: [] as boolean[] }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getMe: async (...given: unknown[]) => {
    expect(given).toEqual([]);
    site.asked++;
    const id = await site.here();
    if (id === "silent") throw new Error("no answer");
    return { user: id && { id } };
  },
}));
/** Everybody who listens for a key that goes, so that a test can play the message of another tab. */
const going = vi.hoisted(() => ({ stops: new Set<() => void>() }));
vi.mock("@/lib/forgetKey", async (original) => {
  const real = await original<typeof import("@/lib/forgetKey")>();
  const onKeyGoing = (stop: () => void) => {
    going.stops.add(stop);
    const end = real.onKeyGoing(stop);
    return () => (going.stops.delete(stop), end());
  };
  return { ...real, onKeyGoing };
});
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));

const provider = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const connect = vi.fn(() => {
  throw new Error("a test tried to open a connection");
});
const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const HELLO = answer(200, { type: "message", role: "assistant", content: [{ type: "text", text: "Hello" }], usage: { output_tokens: 1 } });
const refuses = (status: number, type: string, message = "no") => answer(status, { type: "error", error: { type, message } });

beforeEach(() => {
  Object.assign(store, { keys: new Map(), did: [], saving: "good", usable: true, removable: true, before: {} });
  Object.assign(site, { here: () => ME, asked: 0, refresh: 0, letGo: [] });
  provider.mockReset().mockImplementation(HELLO);
  vi.stubGlobal("fetch", provider);
  vi.spyOn(Socket.prototype, "connect").mockImplementation(connect as never);
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
});
afterEach(() => {
  expect(connect).not.toHaveBeenCalled();
  for (const [url] of provider.mock.calls) expect(new URL(url).origin).toBe("https://api.minimax.io");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Every text in what was drawn: the props of every element, however deep. Functions and refs are not text. */
const textsOf = (tree: unknown) => JSON.stringify(tree, (key, value) => (key === "_owner" || key === "_store" || key === "ref" || typeof value === "function" ? undefined : value));
const words = (el: unknown): string => {
  if (typeof el === "string" || typeof el === "number") return String(el);
  if (Array.isArray(el)) return el.map(words).join("");
  const props = (el as ReactElement<{ children?: unknown }> | null)?.props;
  return props ? words(props.children) : "";
};

/** The panel, with a field of its own that holds what a person typed. */
async function open(person = ME) {
  const field = { value: "" };
  const s = stage(KeyOfPair, { person, pair: "minimax-flash" }, [[MeContext, { refresh: async () => void site.refresh++ }], [LetGo, (typed: boolean) => void site.letGo.push(typed)]], (el) => (el.type === "input" ? field : null));
  await s.settle();
  // the removal is a part of its own: what it draws now stands on a stage of its own
  const removal = () => stage(RemoveKey, s.props(RemoveKey)!);
  const button = (label: string) => [...s.all(Button), ...removal().all(Button)].find((b) => words(b) === label);
  const press = (label: string) => {
    const b = button(label);
    if (!b) throw new Error(`no button "${label}"`);
    if (!b.props.disabled) (b.props.onClick as () => void)();
    s.draw();
  };
  const input = () => s.all("input")[0]?.props as (Record<string, unknown> & { onChange(e: object): void; onKeyDown(e: object): void }) | undefined;
  return {
    ...s,
    field,
    button,
    press,
    input,
    type: (text: string) => {
      field.value = text;
      input()!.onChange({ target: field });
      s.draw();
    },
    /** The box with the answer: its role (its own, or that of the live region it stands in) and its words. */
    box: () => {
      const box = [...s.all(Notice), ...removal().all(Notice)][0];
      return box ? { alert: box.props.role === "alert", tone: box.props.tone, says: words(box) } : null;
    },
    says: () => words(s.tree()) + words(removal().tree()),
  };
}
type Panel = Awaited<ReturnType<typeof open>>;
const testTyped = async (p: Panel, key = KEY) => {
  p.type(key);
  p.press("Test key");
  await p.settle();
};

describe("the field", () => {
  it("is a password field that no browser fills in and no password manager keeps, with no name and in no form", () => {
    const html = renderToStaticMarkup(createElement(OwnKeyForm, { person: ME })).replace(/&#x27;/g, "'");
    const input = html.match(/<input[^>]*>/)![0];
    for (const part of ['type="password"', 'autoComplete="one-time-code"', 'data-1p-ignore=""', 'data-lpignore="true"', 'data-bwignore=""', 'spellCheck="false"', 'autoCapitalize="none"', 'placeholder="Paste your key"']) expect(input).toContain(part);
    expect(input).not.toMatch(/ name=| value=/);
    expect(html).not.toContain("<form");
    expect(html).toContain(`<label for="${input.match(/ id="([^"]+)"/)![1]}"`);
    expect(html).toContain(">MiniMax key</label>");
  });
  it("the model is picked from the fixed pairs: one today", () => {
    const html = renderToStaticMarkup(createElement(OwnKeyForm, { person: ME }));
    expect([...html.matchAll(/<option[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(["MiniMax M3.1 Flash"]);
    expect(html).toMatch(/<label for="([^"]+)"[^>]*>Model<\/label>[\s\S]*<select id="\1"/);
  });
  it("Show and Hide change how it looks and nothing else", async () => {
    const p = await open();
    p.type(KEY);
    expect(p.input()!.type).toBe("password");
    p.press("Show");
    expect(p.input()!.type).toBe("text");
    p.press("Hide");
    expect(p.input()!.type).toBe("password");
    expect(p.field.value).toBe(KEY);
  });
  it("empty: what to do, and Test key is off. Typed: it is to be tested", async () => {
    const p = await open();
    expect(p.says()).toContain("Paste the key from your MiniMax account, then test it.");
    expect(p.button("Test key")!.props.disabled).toBe(true);
    p.type("  ");
    expect(p.button("Test key")!.props.disabled).toBe(true);
    p.type(KEY);
    expect(p.says()).toContain("Test the key before you draw with it.");
    expect(p.button("Test key")!.props).toMatchObject({ disabled: false, variant: "primary" });
  });
  it("Enter in the field tests too, once for each press", async () => {
    const p = await open();
    p.type(KEY);
    p.input()!.onKeyDown({ key: "a", repeat: false });
    p.input()!.onKeyDown({ key: "Enter", repeat: true });
    expect(provider).not.toHaveBeenCalled();
    p.input()!.onKeyDown({ key: "Enter", repeat: false });
    await p.settle();
    expect(provider).toHaveBeenCalledTimes(1);
  });
});

describe("Where your key lives", () => {
  it("says it, word for word: each sentence is a promise that the code must keep", async () => {
    const p = await open();
    const box = p.all("section")[0];
    expect(p.all("h3").map(words)).toEqual(["Where your key lives"]);
    expect((box.props.children as unknown[]).slice(1, 3).map(words)).toEqual([
      "Your key stays in this browser. It is never sent to PanelSummary's server. When your manga draws, this page talks to MiniMax directly. You can check this in the browser's network tab.",
      "Saved in this browser only. On a new phone or computer, add it again. Signing out removes it.",
    ]);
  });
});

describe("another account on the same page", () => {
  it("gets a panel of its own: nothing of the panel before is in it", () => {
    const s = stage(OwnKeyForm, { person: ME });
    const before = s.all(KeyOfPair)[0];
    s.again({ person: "u2" });
    const after = s.all(KeyOfPair)[0];
    expect(after.props).toEqual({ person: "u2", pair: "minimax-flash" });
    expect(after.key).not.toBe(before.key); // React keeps the state, and the field with its text, of a part whose key stays the same
    expect([before.key, after.key].every(Boolean)).toBe(true);
  });
});

describe("Test key says what MiniMax said", () => {
  it.each<[string, () => Promise<Response>, string]>([
    ["wrong", refuses(401, "authentication_error"), "MiniMax said this key is wrong. Check you copied all of it, then test again."],
    ["no credit", refuses(402, "billing_error"), "The key is right, but your MiniMax account has no credit left. Add credit at MiniMax, then test again."],
    ["limit", refuses(429, "rate_limit_error"), "MiniMax says this key reached its limit. Try again later."],
    ["no answer", () => Promise.reject(new TypeError("Failed to fetch")), "MiniMax did not answer. Check your connection, then test again."],
  ])("%s: an alert, nothing is saved, and the key stays in the field to be mended", async (_, says, sentence) => {
    provider.mockImplementation(says);
    const p = await open();
    await testTyped(p);
    expect(p.box()).toEqual({ alert: true, tone: "needs", says: sentence });
    expect(store.keys.size).toBe(0);
    expect(p.field.value).toBe(KEY);
    // typing on takes the old answer away
    p.type(KEY + "4");
    expect(p.box()).toBeNull();
    expect(p.says()).toContain("Test the key before you draw with it.");
  });
  it("while it runs: the words, one request, and neither the field nor the button takes anything", async () => {
    let done!: (r: Response) => void;
    provider.mockImplementation(() => new Promise((r) => (done = r)));
    const p = await open();
    await testTyped(p);
    expect(p.box()).toEqual({ alert: false, tone: "wait", says: "Testing the key… Asking MiniMax for one short answer." });
    expect(p.input()!.readOnly).toBe(true);
    expect(p.button("Test key")!.props.disabled).toBe(true);
    p.input()!.onKeyDown({ key: "Enter", repeat: false });
    await p.settle();
    expect(provider).toHaveBeenCalledTimes(1);
    done(await HELLO());
    await p.settle();
    expect(p.box()!.says).toBe("Key works: MiniMax answered.");
  });
  it("works: it is saved for this person, noted as tested, and the field is emptied and gone", async () => {
    const p = await open();
    await testTyped(p, `  ${KEY}\n`);
    expect(p.box()).toEqual({ alert: false, tone: "info", says: "Key works: MiniMax answered." });
    expect([...store.keys]).toEqual([["u1 minimax-flash", { key: KEY, tested: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) }]]);
    expect(p.field.value).toBe("");
    expect(p.input()).toBeUndefined();
    expect(p.says()).toContain("A key is saved in this browser.");
  });
  it("the status words stand in a live region that is there before them", async () => {
    const p = await open();
    const regions = () => p.all("div").filter((d) => d.props.role === "status");
    expect(regions()).toHaveLength(1);
    await testTyped(p);
    expect(words(regions()[0])).toBe("Key works: MiniMax answered.");
  });
});

describe("another tab has signed this person out, or signed somebody else in", () => {
  /** The same answers, one after the other; the last one stays. */
  const answers = (...ids: (string | null)[]) => (site.here = () => (ids.length > 1 ? ids.shift()! : ids[0]));

  it.each([["nobody is here", null], ["another account is here", "u2"]])("%s: the typed key does not go out, is not saved, and leaves the field; the page asks who is here", async (_, id) => {
    answers(id);
    const p = await open();
    await testTyped(p);
    expect(provider).not.toHaveBeenCalled();
    expect(store.keys.size).toBe(0);
    expect(p.field.value).toBe("");
    expect(p.box()).toBeNull();
    expect(site.refresh).toBe(1);
    expect(site.letGo).toEqual([true]); // the page says why the typed key is gone
  });
  it.each([["nobody", null], ["another account", "u2"]])("it happens while MiniMax is asked (then %s is here): the key works, and is saved under no account", async (_, id) => {
    answers(ME, id);
    const p = await open();
    await testTyped(p);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(store.did).not.toContain("save");
    expect(p.field.value).toBe("");
    expect(p.box()).toBeNull();
    expect(site.refresh).toBe(1);
    expect(site.letGo).toEqual([true]); // the page says why the typed key is gone
  });
  it("our server does not say who is here: the key does not go out, and stays in the field to try again", async () => {
    answers("silent");
    const p = await open();
    await testTyped(p);
    expect(p.box()).toEqual({ alert: true, tone: "needs", says: "PanelSummary did not answer. Your key was not sent. Check your connection, then test again." });
    expect(provider).not.toHaveBeenCalled();
    expect(p.field.value).toBe(KEY);
    expect(site.refresh).toBe(0);
    answers(ME);
    p.press("Test key");
    await p.settle();
    expect(p.box()!.says).toBe("Key works: MiniMax answered.");
  });
  it("our server does not say it again before the save: the key is not saved, and the panel says so", async () => {
    answers(ME, "silent");
    const p = await open();
    await testTyped(p);
    expect(p.box()).toEqual({ alert: true, tone: "needs", says: "The key works, but it is not saved. PanelSummary did not answer. Check your connection, then test again." });
    expect(store.did).not.toContain("save");
    expect(p.field.value).toBe(KEY);
    expect(p.says()).not.toContain("A key is saved");
  });
  it("a saved key does not go out either when somebody else is here, or when nobody says who is", async () => {
    store.keys.set("u1 minimax-flash", { key: OTHER, tested: "2026-12-01T00:00:00.000Z" });
    const p = await open();
    answers("silent");
    p.press("Test key");
    await p.settle();
    expect(p.box()!.says).toMatch(/^PanelSummary did not answer\./);
    answers("u2");
    p.press("Test key");
    await p.settle();
    expect(store.did).not.toContain("read");
    expect(provider).not.toHaveBeenCalled();
    expect(site.refresh).toBe(1);
    expect(site.letGo).toEqual([false]);
  });
  it("a removal says that the key is gone to the person whose key it is. Without an answer it says so too: that is about this browser", async () => {
    store.keys.set("u1 minimax-flash", { key: OTHER, tested: null });
    const p = await open();
    answers("u2");
    p.press("Remove key from this browser");
    await p.settle();
    expect(store.keys.size).toBe(0);
    expect(p.says()).not.toContain("The key is gone");
    expect(site.refresh).toBe(1);
    expect(site.letGo).toEqual([false]);
    store.keys.set("u1 minimax-flash", { key: OTHER, tested: null });
    const q = await open();
    answers("silent");
    q.press("Remove key from this browser");
    await q.settle();
    expect(q.says()).toContain("The key is gone from this browser.");
  });
});

describe("the key is in the field, and nowhere in what React keeps", () => {
  it("not in any draw: typed, shown, tested, wrong, saved, replaced", async () => {
    const p = await open();
    const seen: string[] = [];
    const look = () => seen.push(textsOf(p.tree()) ?? "");
    p.type(KEY);
    look();
    p.press("Show");
    look();
    provider.mockImplementation(refuses(401, "authentication_error", `bad key ${KEY}`));
    p.press("Test key");
    look();
    await p.settle();
    look();
    provider.mockImplementation(HELLO);
    p.press("Test key");
    await p.settle();
    look();
    p.press("Use another key");
    look();
    expect(seen).toHaveLength(6);
    for (const text of seen) {
      expect(text.length).toBeGreaterThan(200);
      expect(text).not.toContain(KEY.slice(-8));
    }
  });
});

describe("the file that has the field", () => {
  const source = readFileSync(new URL("./OwnKeyForm.tsx", import.meta.url), "utf8");
  it.each(["console", "localStorage", "sessionStorage", "cookie", "history", "location", "fetch", "sendBeacon", "postMessage", "@/lib/api", "useSyncExternalStore", "createContext", "dangerously"])("has no %s", (word) => {
    expect(source).not.toContain(word);
  });
  it("reads the field in the test alone: the other reads only ask whether it is empty", () => {
    expect(source.match(/[^\n]*\.value\b[^\n]*/g)!.map((l) => l.trim())).toEqual([
      expect.stringContaining("<select"),
      expect.stringContaining('field.current.value = ""'),
      expect.stringContaining("const typed = hasField ? (field.current?.value.trim()"),
      expect.stringContaining('typed: e.target.value.trim() !== ""'),
    ]);
  });
});

describe("a browser that can't keep a key", () => {
  const NO = "This browser can't keep a key. Private windows often can't. Use a normal window.";
  it("says so when the panel opens, and a test there sends no request", async () => {
    store.usable = false;
    const p = await open();
    expect(p.box()).toEqual({ alert: true, tone: "needs", says: NO });
    await testTyped(p);
    expect(p.box()!.says).toBe(NO);
    expect(provider).not.toHaveBeenCalled();
    // it was only for a moment
    store.usable = true;
    p.press("Test key");
    await p.settle();
    expect(p.box()!.says).toBe("Key works: MiniMax answered.");
  });
  it("says so when the save fails, also when an older key is there", async () => {
    store.keys.set("u1 minimax-flash", { key: OTHER, tested: "2026-12-01T00:00:00.000Z" });
    store.saving = "fails";
    const p = await open();
    p.press("Use another key");
    await testTyped(p);
    expect(p.box()!.says).toBe(NO);
    expect(store.keys.get("u1 minimax-flash")!.key).toBe(OTHER);
  });
  it("does not say so when the save was only told too late: the key is there", async () => {
    store.saving = "late";
    const p = await open();
    await testTyped(p);
    expect(p.box()!.says).toBe("Key works: MiniMax answered.");
    expect(p.field.value).toBe("");
    expect(store.keys.get("u1 minimax-flash")).toEqual({ key: KEY, tested: expect.any(String) });
  });
});

describe("a key that is saved already", () => {
  beforeEach(() => void store.keys.set("u1 minimax-flash", { key: OTHER, tested: "2026-12-01T00:00:00.000Z" }));

  it("after a reload the panel says so. It has no field, and the key is not read", async () => {
    const p = await open();
    expect(p.says()).toContain("A key is saved in this browser.");
    expect(p.input()).toBeUndefined();
    expect(store.did).toEqual(["look"]);
    expect(p.box()).toBeNull();
    expect(p.says()).not.toContain("Test the key before");
  });
  it("one that was saved and never seen to work is to be tested", async () => {
    store.keys.get("u1 minimax-flash")!.tested = null;
    expect((await open()).says()).toContain("Test the key before you draw with it.");
  });
  it("is another person's: it is not theirs to see", async () => {
    const p = await open("u2");
    expect(p.says()).not.toContain("A key is saved");
    expect(p.input()).toBeDefined();
  });
  it("Test key tests the saved one (after MiniMax refused it in a run, say)", async () => {
    const p = await open();
    p.press("Test key");
    await p.settle();
    expect(provider.mock.calls[0][1].headers).toMatchObject({ authorization: `Bearer ${OTHER}` });
    expect(p.box()!.says).toBe("Key works: MiniMax answered.");
    expect(store.keys.get("u1 minimax-flash")).toEqual({ key: OTHER, tested: expect.not.stringContaining("2026-12-01") });
    provider.mockImplementation(refuses(401, "authentication_error"));
    p.press("Test key");
    await p.settle();
    expect(p.box()!.says).toMatch(/^MiniMax said this key is wrong\./);
    expect(p.says()).toContain("A key is saved in this browser.");
  });
  it("Use another key opens an empty field; the saved one stays until the new one works", async () => {
    const p = await open();
    p.press("Use another key");
    expect(p.button("Use another key")!.props["aria-expanded"]).toBe(true);
    expect(p.field.value).toBe("");
    provider.mockImplementation(refuses(401, "authentication_error"));
    await testTyped(p);
    expect(store.keys.get("u1 minimax-flash")!.key).toBe(OTHER);
    provider.mockImplementation(HELLO);
    p.press("Test key");
    await p.settle();
    expect(store.keys.get("u1 minimax-flash")!.key).toBe(KEY);
    expect(p.input()).toBeUndefined();
  });
  it("Use another key once more takes the field away again", async () => {
    const p = await open();
    p.press("Use another key");
    p.type(KEY);
    p.press("Use another key");
    expect(p.input()).toBeUndefined();
    expect(p.field.value).toBe("");
    expect(p.says()).not.toContain("Test the key before");
  });
});

describe("Remove key from this browser", () => {
  const REMOVE = "Remove key from this browser";
  beforeEach(() => void store.keys.set("u1 minimax-flash", { key: OTHER, tested: "2026-12-01T00:00:00.000Z" }));

  it("removes it, says that it is gone, and the panel starts again", async () => {
    const p = await open();
    p.press(REMOVE);
    await p.settle();
    expect(store.keys.size).toBe(0);
    expect(p.says()).toContain("The key is gone from this browser.");
    expect(p.says()).toContain("Paste the key from your MiniMax account, then test it.");
    expect(p.button(REMOVE)).toBeUndefined();
    p.type(KEY);
    expect(p.says()).not.toContain("The key is gone");
  });
  it("is not there while there is nothing to remove", async () => {
    store.keys.clear();
    expect((await open()).button(REMOVE)).toBeUndefined();
  });
  it("is there when the browser does not say whether there is a key", async () => {
    store.usable = false;
    expect((await open()).button(REMOVE)).toBeDefined();
  });
  it("says when it did not work, and can be pressed again", async () => {
    store.removable = false;
    const p = await open();
    p.press(REMOVE);
    await p.settle();
    expect(p.box()).toEqual({ alert: true, tone: "needs", says: "The key could not be removed. Try again. To be sure, delete the key at MiniMax." });
    expect(p.says()).toContain("A key is saved in this browser.");
    store.removable = true;
    p.press(REMOVE);
    await p.settle();
    expect(p.says()).toContain("The key is gone from this browser.");
  });
  it("our server is slow: the key is gone, and after 2 seconds the panel says so without its answer", async () => {
    const waits: [() => void, number][] = [];
    Object.assign(window, { setTimeout: (run: () => void, ms: number) => waits.push([run, ms]), clearTimeout: () => undefined });
    const p = await open();
    let answers!: (id: string) => void;
    site.here = () => new Promise((r) => (answers = r));
    p.press(REMOVE);
    await p.settle();
    expect(store.keys.size).toBe(0);
    expect(p.says()).not.toContain("The key is gone");
    for (const [run, ms] of waits) if (ms <= 2000) run();
    await p.settle();
    expect(p.says()).toContain("The key is gone from this browser.");
    answers("u2"); // later than anybody waits
    await p.settle();
    expect(p.says()).toContain("The key is gone from this browser.");
  });
  it("one that was told too late is gone all the same", async () => {
    const p = await open();
    store.removable = false;
    store.before.remove = () => store.keys.clear();
    p.press(REMOVE);
    await p.settle();
    expect(p.says()).toContain("The key is gone from this browser.");
  });
});

describe("a key that goes while it is being tested is not saved after it", () => {
  /** A test that waits for its answer. */
  const testing = async () => {
    let done!: () => void;
    provider.mockImplementation(async () => (await new Promise<void>((r) => (done = r)), HELLO()));
    const p = await open();
    await testTyped(p);
    expect(p.box()!.tone).toBe("wait");
    return { p, done: () => done() };
  };
  it("somebody signs out, here or in another tab: the field is empty at once, and nothing is saved", async () => {
    const { p, done } = await testing();
    await forgetKeys();
    await p.settle();
    expect(p.field.value).toBe("");
    expect(p.box()).toBeNull();
    done();
    await p.settle();
    expect(store.did).not.toContain("save"); // not for a moment either
    expect(store.keys.size).toBe(0);
    expect(p.box()).toBeNull();
    expect(p.says()).not.toContain("A key is saved");
  });
  it("it goes while it is being saved: it is taken out again", async () => {
    const p = await open();
    store.before.save = () => {
      store.before.save = undefined;
      void forgetKeys();
    };
    await testTyped(p);
    expect(store.did.filter((d) => d === "remove")).toHaveLength(2);
    expect(store.keys.size).toBe(0);
    expect(p.says()).not.toContain("A key is saved");
  });
  it("it goes while the test is being noted, after the save: it is taken out again too", async () => {
    const p = await open();
    // another tab removed the keys, and its message comes only now: this tab saved after that removal
    store.before.mark = () => {
      store.before.mark = undefined;
      for (const stop of going.stops) stop();
    };
    await testTyped(p);
    expect(store.keys.size).toBe(0);
    expect(p.says()).not.toContain("A key is saved");
  });
  it.each<[string, (p: Panel) => void]>([
    ["the key goes", () => going.stops.forEach((stop) => stop())],
    ["the person leaves the panel", (p) => p.leave()],
  ])("%s while our server is asked again who is here, just before the save: it is not saved, not for a moment either", async (_, happens) => {
    const p = await open();
    site.here = () => {
      if (site.asked === 2) happens(p);
      return ME;
    };
    await testTyped(p);
    expect(site.asked).toBe(2);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(store.did).not.toContain("save");
    expect(store.did).not.toContain("remove");
    expect(p.field.value).toBe("");
  });
  it("and when it can't be taken out again, the panel says so and keeps the button", async () => {
    const p = await open();
    store.before.mark = () => {
      store.before.mark = undefined;
      store.removable = false;
      for (const stop of going.stops) stop();
    };
    await testTyped(p);
    expect(store.keys.size).toBe(1);
    expect(p.box()!.says).toMatch(/^The key could not be removed\./);
    expect(p.button("Remove key from this browser")).toBeDefined();
  });
  it("the message comes when all is done, or the removal it spoke of failed: the panel looks again, and offers the button", async () => {
    const waits: (() => void)[] = [];
    Object.assign(window, { setTimeout: (run: () => void) => waits.push(run) });
    const p = await open();
    await testTyped(p);
    for (const stop of going.stops) stop();
    await p.settle();
    expect(p.says()).not.toContain("A key is saved");
    p.type("mmfake-somethingElse123"); // what the person types meanwhile stays where it is
    waits.forEach((run) => run());
    await p.settle();
    expect(p.says()).toContain("A key is saved in this browser.");
    expect(p.button("Remove key from this browser")).toBeDefined();
    expect(p.input()).toBeDefined();
    expect(p.field.value).toBe("mmfake-somethingElse123");
    // it did go: nothing changes
    store.keys.clear();
    for (const stop of going.stops) stop();
    waits.pop()!();
    await p.settle();
    expect(p.says()).not.toContain("A key is saved");
  });
  it("a saved key that is only tested again: a key that another tab saved meanwhile stays", async () => {
    store.keys.set("u1 minimax-flash", { key: OTHER, tested: null });
    const p = await open();
    store.before.mark = () => {
      store.before.mark = undefined;
      for (const stop of going.stops) stop();
      store.keys.set("u1 minimax-flash", { key: KEY, tested: null });
    };
    p.press("Test key");
    await p.settle();
    expect(store.keys.get("u1 minimax-flash")!.key).toBe(KEY);
    expect(store.did).not.toContain("remove");
  });
  it("the person has left the panel: nobody sees the answer, so nothing is saved", async () => {
    const { p, done } = await testing();
    p.leave();
    expect(p.field.value).toBe("");
    done();
    await p.settle();
    expect(store.did).not.toContain("save");
    expect(store.keys.size).toBe(0);
  });
});
