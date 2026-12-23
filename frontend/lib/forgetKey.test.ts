import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Two tabs of one browser: the module twice, with the browser's own BroadcastChannel between them (Node has the same one).
type Tab = typeof import("./forgetKey");
const removed = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock("@/lib/ownKey/keyStore", () => ({ removeKeys: removed }));
const openTab = async (): Promise<Tab> => {
  vi.resetModules();
  return import("./forgetKey");
};
const soon = () => new Promise((r) => setTimeout(r, 50));

let log: string[] = [];
let ends: (() => void)[] = [];
const listen = (tab: Tab, name: string, stop = () => void log.push(name)) => {
  const end = tab.onKeyGoing(stop);
  ends.push(end);
  return end;
};
beforeEach(() => {
  log = [];
  removed.mockReset().mockImplementation(async () => void log.push("removed"));
});
afterEach(() => {
  ends.forEach((end) => end());
  ends = [];
  vi.unstubAllGlobals();
});

describe("taking the key out of this browser", () => {
  it("first ends what this page does with it, then removes it", async () => {
    const tab = await openTab();
    listen(tab, "relay");
    listen(tab, "panel");
    await tab.forgetKeys();
    expect(log).toEqual(["relay", "panel", "removed"]);
    await soon();
    expect(log).toEqual(["relay", "panel", "removed"]); // its own message does not come back to it
  });

  it("tells the other open tabs too, whether this one listens itself or not", async () => {
    const one = await openTab();
    const two = await openTab();
    listen(two, "two");
    await one.forgetKeys();
    await vi.waitFor(() => expect(log).toContain("two"));
    listen(one, "one");
    log = [];
    await one.forgetKeys();
    await vi.waitFor(() => expect(log).toContain("two"));
    expect(log.filter((x) => x === "one")).toHaveLength(1);
  });

  it("tells the other tabs before the removal starts, not after it: a removal can take 5 seconds, or fail", async () => {
    const one = await openTab();
    const two = await openTab();
    listen(two, "two");
    let done!: () => void;
    removed.mockImplementation(() => new Promise((r) => (done = () => (log.push("removed"), r()))));
    const gone = one.forgetKeys();
    await vi.waitFor(() => expect(log).toEqual(["two"]));
    done();
    await gone;
    expect(log).toEqual(["two", "removed"]);
    removed.mockRejectedValue(new Error("This browser can't keep a key."));
    log = [];
    await expect(one.forgetKeys()).rejects.toThrow();
    await vi.waitFor(() => expect(log).toEqual(["two"]));
  });

  it("a page that has stopped listening is not called", async () => {
    const one = await openTab();
    const two = await openTab();
    listen(one, "one")();
    listen(two, "two")();
    await one.forgetKeys();
    await soon();
    expect(log).toEqual(["removed"]);
  });

  it("a fault of one page, or a browser without this kind of message, keeps nothing from being removed", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const tab = await openTab();
    listen(tab, "broken", () => {
      throw new Error("a fault");
    });
    listen(tab, "relay");
    await tab.forgetKeys();
    expect(log).toEqual(["relay", "removed"]);
  });

  it("says when it is not sure that the key is gone", async () => {
    const tab = await openTab();
    removed.mockRejectedValue(new Error("This browser can't keep a key."));
    await expect(tab.forgetKeys()).rejects.toThrow();
  });
});
