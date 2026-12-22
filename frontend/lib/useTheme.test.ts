import { afterEach, describe, expect, it } from "vitest";
import { subscribeTheme } from "./useTheme";

// followStoredTheme and the one listener that follows another tab are in lib/theme.ts (keepThemeColor), tested in theme.test.ts.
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

  it("each user only reads the theme again on storage (its own listener); none of them applies another tab's theme", () => {
    fakeWindow();
    const a = () => undefined;
    const b = () => undefined;
    const stopA = subscribeTheme(a);
    const stopB = subscribeTheme(b);
    expect(listeners.storage).toEqual([a, b]);
    stopA();
    expect(listeners.storage).toEqual([b]);
    stopB();
    expect(listeners.storage ?? []).toHaveLength(0);
    expect(listeners["ps-theme-change"] ?? []).toHaveLength(0);
  });
});
