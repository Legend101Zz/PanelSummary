import { afterEach, describe, expect, it, vi } from "vitest";
import { THEME_KEY } from "./theme";
import { followStoredTheme, subscribeTheme } from "./useTheme";

describe("another tab changes the theme", () => {
  it("a storage event for the theme key, or a cleared storage, applies the stored theme once", () => {
    for (const key of [THEME_KEY, null]) {
      const apply = vi.fn();
      followStoredTheme({ key }, apply, () => "dark");
      expect(apply).toHaveBeenCalledTimes(1);
      expect(apply).toHaveBeenCalledWith("dark");
    }
  });

  it("an event for any other key does nothing", () => {
    const apply = vi.fn();
    followStoredTheme({ key: "ps-view" }, apply, () => "dark");
    followStoredTheme({ key: "" }, apply, () => "dark");
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("subscribeTheme", () => {
  type L = (e: unknown) => void;
  let listeners: Record<string, L[]>;
  const fakeWindow = () => {
    listeners = {};
    (globalThis as { window?: unknown }).window = {
      addEventListener: (t: string, l: L) => void (listeners[t] ??= []).push(l),
      removeEventListener: (t: string, l: L) => void (listeners[t] = (listeners[t] ?? []).filter((x) => x !== l)),
    };
  };
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("two consumers share one tab-following listener, and the last one out removes it", () => {
    fakeWindow();
    const a = subscribeTheme(() => undefined);
    const b = subscribeTheme(() => undefined);
    // each consumer listens for storage to re-read; one more listener follows the other tab, once for all of them
    expect(listeners.storage).toHaveLength(3);
    a();
    expect(listeners.storage).toHaveLength(2);
    b();
    expect(listeners.storage ?? []).toHaveLength(0);
    expect(listeners["ps-theme-change"] ?? []).toHaveLength(0);
  });
});
