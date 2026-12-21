import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FADE_MS, bulbCentre, revealRadius, switchMode, switchTheme } from "./themeSwitch";
import type { SwitchDoc } from "./themeSwitch";

function deferred() {
  let resolve!: (v?: unknown) => void;
  let reject!: (e?: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** A fake document: an <html> that records attributes and style properties, and an optional startViewTransition. */
function fakeDoc(startViewTransition?: SwitchDoc["startViewTransition"]) {
  const attrs: Record<string, string> = {};
  const props: Record<string, string> = {};
  const documentElement = {
    setAttribute: (k: string, v: string) => void (attrs[k] = v),
    removeAttribute: (k: string) => void delete attrs[k],
    getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
    style: {
      setProperty: (k: string, v: string) => void (props[k] = v),
      removeProperty: (k: string) => void delete props[k],
    },
  } as unknown as HTMLElement;
  const doc: SwitchDoc = { documentElement, startViewTransition };
  return { doc, attrs, props };
}

const view = { width: 300, height: 400 };

describe("switchMode", () => {
  const vt = () => ({ finished: Promise.resolve() });
  it("picks reveal, fade or instant", () => {
    expect(switchMode({ startViewTransition: vt }, false)).toBe("reveal");
    expect(switchMode({}, false)).toBe("fade");
    expect(switchMode({ startViewTransition: vt }, true)).toBe("instant");
    expect(switchMode({}, true)).toBe("instant");
  });
});

describe("the reveal's geometry", () => {
  it("measures from the bulb", () => {
    expect(bulbCentre({ left: 100, top: 20, width: 20, height: 12 })).toEqual({ x: 110, y: 26 });
    expect(revealRadius({ x: 0, y: 0 }, { width: 300, height: 400 })).toBe(500);
    expect(revealRadius({ x: 300, y: 400 }, { width: 300, height: 400 })).toBe(500);
    expect(revealRadius({ x: 150, y: 200 }, { width: 300, height: 400 })).toBe(250);
  });
  it("rounds the radius up", () => {
    expect(revealRadius({ x: 1, y: 1 }, { width: 10, height: 10 })).toBe(13);
  });
});

describe("switchTheme", () => {
  let unhandled: unknown[];
  const onUnhandled = (e: unknown) => void unhandled.push(e);
  beforeEach(() => {
    unhandled = [];
    process.on("unhandledRejection", onUnhandled);
  });
  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    vi.useRealTimers();
  });

  it("a reveal applies the new theme inside the transition's update", () => {
    const finished = deferred();
    let update: (() => void) | undefined;
    const vt = vi.fn((cb: () => void) => {
      update = cb;
      return { finished: finished.promise };
    });
    const { doc, attrs, props } = fakeDoc(vt);
    const apply = vi.fn();
    const mode = switchTheme({ apply, origin: { x: 110, y: 26 }, view, doc, reducedMotion: false });
    expect(mode).toBe("reveal");
    expect(vt).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    expect(attrs["data-theme-switch"]).toBe("reveal");
    expect(props["--reveal-x"]).toBe("110px");
    expect(props["--reveal-y"]).toBe("26px");
    expect(props["--reveal-r"]).toBe(`${revealRadius({ x: 110, y: 26 }, view)}px`);
    update!();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("clears the mark and the properties when the reveal has finished", async () => {
    const finished = deferred();
    const { doc, attrs, props } = fakeDoc((cb) => (cb(), { finished: finished.promise }));
    switchTheme({ apply: vi.fn(), origin: { x: 1, y: 2 }, view, doc, reducedMotion: false });
    expect(attrs["data-theme-switch"]).toBe("reveal");
    finished.resolve();
    await flush();
    expect(attrs).toEqual({});
    expect(props).toEqual({});
  });

  it("a second switch while a reveal runs is ignored and apply runs once", async () => {
    const finished = deferred();
    const { doc } = fakeDoc((cb) => (cb(), { finished: finished.promise }));
    const apply = vi.fn();
    const o = { apply, origin: { x: 1, y: 2 }, view, doc, reducedMotion: false };
    expect(switchTheme(o)).toBe("reveal");
    expect(switchTheme(o)).toBeNull();
    expect(apply).toHaveBeenCalledTimes(1);
    finished.resolve();
    await flush();
    expect(switchTheme(o)).toBe("reveal");
  });

  it("reduced motion switches at once with no transition", () => {
    const vt = vi.fn(() => ({ finished: Promise.resolve() }));
    const { doc, attrs, props } = fakeDoc(vt);
    const apply = vi.fn();
    expect(switchTheme({ apply, origin: { x: 1, y: 2 }, view, doc, reducedMotion: true })).toBe("instant");
    expect(vt).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(attrs).toEqual({});
    expect(props).toEqual({});
  });

  it("an instant switch never marks the page busy", () => {
    const { doc } = fakeDoc();
    const apply = vi.fn();
    const o = { apply, origin: { x: 1, y: 2 }, view, doc, reducedMotion: true };
    expect(switchTheme(o)).toBe("instant");
    expect(switchTheme(o)).toBe("instant");
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("without View Transitions the theme changes at once and the fade ends after 200 ms", () => {
    vi.useFakeTimers();
    const { doc, attrs, props } = fakeDoc();
    const apply = vi.fn();
    const o = { apply, origin: { x: 1, y: 2 }, view, doc, reducedMotion: false };
    expect(FADE_MS).toBe(200);
    expect(switchTheme(o)).toBe("fade");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(attrs["data-theme-switch"]).toBe("fade");
    expect(switchTheme(o)).toBeNull();
    vi.advanceTimersByTime(199);
    expect(attrs["data-theme-switch"]).toBe("fade");
    vi.advanceTimersByTime(1);
    expect(attrs).toEqual({});
    expect(props).toEqual({});
    expect(switchTheme(o)).toBe("fade");
  });

  it("a transition that fails still frees the lamp, and the theme was applied", async () => {
    const finished = deferred();
    const { doc, attrs, props } = fakeDoc((cb) => (cb(), { finished: finished.promise }));
    const apply = vi.fn();
    const o = { apply, origin: { x: 1, y: 2 }, view, doc, reducedMotion: false };
    expect(switchTheme(o)).toBe("reveal");
    finished.reject(new DOMException("skipped", "AbortError"));
    await flush();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(attrs).toEqual({});
    expect(props).toEqual({});
    expect(switchTheme(o)).toBe("reveal");
    await new Promise((r) => setTimeout(r, 0));
    expect(unhandled).toEqual([]);
  });

  it("a skipped transition whose update never ran still applies the theme once, with no unhandled rejection", async () => {
    const finished = deferred();
    const ready = deferred();
    const done = deferred();
    const { doc, attrs } = fakeDoc(() => ({ finished: finished.promise, ready: ready.promise, updateCallbackDone: done.promise }));
    const apply = vi.fn();
    const o = { apply, origin: { x: 1, y: 2 }, view, doc, reducedMotion: false };
    expect(switchTheme(o)).toBe("reveal");
    const abort = new DOMException("skipped", "AbortError");
    ready.reject(abort);
    done.reject(abort);
    finished.reject(abort);
    await flush();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(attrs).toEqual({});
    await new Promise((r) => setTimeout(r, 0));
    expect(unhandled).toEqual([]);
  });

  it("a startViewTransition that throws still applies the theme and frees the lamp", () => {
    const { doc, attrs, props } = fakeDoc(() => {
      throw new Error("not now");
    });
    const apply = vi.fn();
    const o = { apply, origin: { x: 1, y: 2 }, view, doc, reducedMotion: false };
    expect(() => switchTheme(o)).not.toThrow();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(attrs).toEqual({});
    expect(props).toEqual({});
    expect(switchTheme(o)).not.toBeNull();
  });

  it("a fade whose apply throws frees the lamp", () => {
    const { doc, attrs } = fakeDoc();
    const o = {
      apply: () => {
        throw new Error("boom");
      },
      origin: { x: 1, y: 2 },
      view,
      doc,
      reducedMotion: false,
    };
    expect(() => switchTheme(o)).toThrow("boom");
    expect(attrs).toEqual({});
    expect(switchTheme({ ...o, apply: vi.fn() })).toBe("fade");
  });

  it("marks the page and sets the three reveal properties BEFORE startViewTransition is called", () => {
    const seen: { attr: string | null; props: Record<string, string> }[] = [];
    let fake!: ReturnType<typeof fakeDoc>;
    fake = fakeDoc(() => {
      seen.push({ attr: fake.attrs["data-theme-switch"] ?? null, props: { ...fake.props } });
      return { finished: new Promise(() => undefined) };
    });
    switchTheme({ apply: vi.fn(), origin: { x: 110, y: 26 }, view, doc: fake.doc, reducedMotion: false });
    expect(seen).toHaveLength(1);
    expect(seen[0].attr).toBe("reveal");
    expect(Object.keys(seen[0].props).sort()).toEqual(["--reveal-r", "--reveal-x", "--reveal-y"]);
    expect(seen[0].props["--reveal-x"]).toBe("110px");
  });

  it("a throw inside apply during a reveal is reported once with console.error, and the page is freed", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const finished = deferred();
      const boom = new Error("boom");
      const { doc, attrs, props } = fakeDoc((cb) => {
        // the browser runs the callback and turns a throw into a rejected promise
        try {
          cb();
        } catch {
          /* rejected updateCallbackDone */
        }
        return { finished: finished.promise };
      });
      const apply = vi.fn(() => {
        throw boom;
      });
      expect(switchTheme({ apply, origin: { x: 1, y: 2 }, view, doc, reducedMotion: false })).toBe("reveal");
      finished.reject(new DOMException("skipped", "AbortError"));
      await flush();
      expect(apply).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]).toContain(boom);
      expect(attrs).toEqual({});
      expect(props).toEqual({});
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });
});

describe("the reveal's look in globals.css", () => {
  const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");
  it("the circle takes the whole 500 ms at a pace the eye can follow: the gentle ease, not the front-loaded one", () => {
    const rule = css.match(/::view-transition-new\(root\)\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("animation: ps-reveal var(--app-reveal) var(--app-ease-back) both");
    expect(rule).not.toMatch(/var\(--app-ease\)/);
  });
});
