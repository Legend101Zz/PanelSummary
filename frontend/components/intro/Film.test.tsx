import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui";
import { emptyPage, stage } from "@/lib/testing/stage";
import { INTRO } from "@/lib/words";
import { Film, ready, type FilmProps } from "./Film";
import styles, { FILM_STYLE } from "./filmStyle";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
// Next gives a picture as an object with its address
vi.mock("./art/page-1.webp", () => ({ default: { src: "/page-1.webp" } }));
vi.mock("./art/page-3.webp", () => ({ default: { src: "/page-3.webp" } }));
vi.mock("./art/page-4.webp", () => ({ default: { src: "/page-4.webp" } }));
vi.mock("./art/page-5.webp", () => ({ default: { src: "/page-5.webp" } }));

/** An element of the page, as far as the film looks at one. */
class El {
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  isConnected = true;
  constructor(public tagName: string, public inside: El[] = []) {}
  hasAttribute = (k: string) => this.attrs.has(k);
  setAttribute = (k: string, v: string) => void this.attrs.set(k, v);
  removeAttribute = (k: string) => void this.attrs.delete(k);
  addEventListener = () => undefined;
  removeEventListener = () => undefined;
  focus = () => void (page.activeElement = this);
  contains = (other: unknown) => other === this || this.inside.includes(other as El);
  getClientRects = () => [1];
  querySelectorAll = () => this.inside;
  /** Which kinds of element this one is, or stands in. */
  closest = (selector: string) => (selector.split(/,\s*/).includes(this.tagName.toLowerCase()) ? this : null);
}

let page: { activeElement: unknown; visibilityState: string; body: { children: El[] }; documentElement: { style: Record<string, string> } };
let keys: Set<(e: object) => void>;
/** Who hears a press on the window, before everybody else. */
let first: { type: string; run: (e: object) => void }[];
/** A press of a finger or a mouse, as far as the window lets it through. */
const pressOn = (target: El, over: object = {}): boolean => {
  let held = false;
  for (const type of ["pointerdown", "mousedown", "click"]) {
    let stopped = false;
    const e = { type, target, detail: type === "pointerdown" ? 0 : 1, timeStamp: performance.now(), preventDefault: () => undefined, stopImmediatePropagation: () => void (stopped = true), ...over };
    for (const h of [...first]) if (h.type === type && !stopped) h.run(e);
    held = stopped;
  }
  return !held;
};
let reduced: boolean;
let feed: El;
let main: El;

beforeEach(() => {
  vi.useFakeTimers();
  keys = new Set();
  first = [];
  reduced = false;
  feed = new El("DIV");
  main = new El("MAIN");
  const heard = (type: string, run: (e: object) => void, on: boolean) => void (type === "keydown" && (on ? keys.add(run) : keys.delete(run)));
  const { window, document } = emptyPage({
    window: {
      addEventListener: (type: string, run: (e: object) => void, capture?: boolean) => void (capture && first.push({ type, run })),
      removeEventListener: (type: string, run: (e: object) => void) => void (first = first.filter((h) => h.type !== type || h.run !== run)),
      innerWidth: 1455,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      matchMedia: () => ({ matches: reduced, addEventListener: () => undefined, removeEventListener: () => undefined }),
    },
    document: {
      activeElement: null,
      body: { children: [] },
      documentElement: { style: { overflow: "", paddingRight: "" }, clientWidth: 1440 },
      getElementById: (id: string) => (id === "main" ? main : null),
      addEventListener: (type: string, run: (e: object) => void) => heard(type, run, true),
      removeEventListener: (type: string, run: (e: object) => void) => heard(type, run, false),
    },
  });
  page = document as unknown as typeof page;
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("HTMLElement", El);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Root = ReactElement<Record<string, (e: object) => void> & { children: unknown }>;

function play(over: Partial<FilmProps> = {}) {
  const onClose = vi.fn();
  const controls = [new El("BUTTON"), new El("A"), new El("A")];
  const layer = new El("DIV", controls);
  page.body.children = [feed, layer, new El("SCRIPT")];
  const s = stage(Film, { onClose, add: "/upload", example: "/books/b1/read", ...over }, [], () => layer);
  const root = () => s.tree() as unknown as Root;
  const whole = () => renderToStaticMarkup(s.tree());
  /** What it shows: without its style, which it brings along. */
  const html = () => whole().replace(/<style>[\s\S]*?<\/style>/, "");
  const event = (over: object = {}) => ({ timeStamp: performance.now(), defaultPrevented: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), target: layer, ...over });
  return {
    onClose,
    layer,
    controls,
    root,
    whole,
    html,
    leave: s.leave,
    /** The words of its buttons in every draw, one after another. */
    everyButton: () => s.history(Button).map((b) => b.children),
    /** The page around it gives it other props. */
    again: (other: Partial<FilmProps>) => s.again({ onClose, add: "/upload", example: "/books/b1/read", ...over, ...other }),
    /** From 1, as the design counts them. */
    scene: () => [...html().matchAll(/<div[^>]*class="[^"]*scene[^"]*"[^>]*data-play="(\w+)"/g)].findIndex((m) => m[1] === "now") + 1,
    marks: () => [...html().matchAll(/<div[^>]*class="[^"]*scene[^"]*"[^>]*data-play="(\w+)"/g)].map((m) => m[1]),
    pass(ms: number) {
      vi.advanceTimersByTime(ms);
      s.draw();
    },
    /** What the browser does with a press: the window hears it first, and the film when nobody has stopped it. True: the control was pressed. */
    click(target: El = layer): boolean {
      const e = event({ target });
      const through = pressOn(target);
      if (through) {
        if (target === controls[0]) (s.all(Button).find((b) => [INTRO.skip, INTRO.close].includes(b.props.children as "Skip"))!.props.onClick as (e: object) => void)(e);
        root().props.onClick(e);
      }
      s.draw();
      return through && e.preventDefault.mock.calls.length === 0;
    },
    /** A press of "Next". */
    next() {
      const button = s.all(Button).find((b) => b.props.children === INTRO.next)!;
      (button.props.onClick as (e: object) => void)(event());
      s.draw();
    },
    key(key: string, over: object = {}) {
      const e = event({ key, ...over });
      [...keys].forEach((run) => run(e));
      s.draw();
      return e;
    },
  };
}
/** The text of a piece of HTML that a screen reader gets, one entry for each element that holds some. */
function heard(html: string): { tag: string; text: string }[] {
  const out: { tag: string; text: string }[] = [];
  const open: { tag: string; hidden: boolean }[] = [];
  for (const [, close, tag, rest, text] of html.matchAll(/<(\/?)([a-z]+[0-9]?)([^>]*)>([^<]*)/g)) {
    if (close) open.pop();
    else if (!/\/$/.test(rest) && !["img", "br"].includes(tag)) open.push({ tag, hidden: /aria-hidden="true"/.test(rest) || !!open.at(-1)?.hidden });
    if (text.trim() && !open.at(-1)?.hidden) out.push({ tag: open.at(-1)!.tag, text: text.replace(/&quot;/g, '"').trim() });
  }
  return out;
}
const SPOKEN = [...INTRO.lines, ...INTRO.steps];

describe("the film is a dialog", () => {
  it("with a name, and marked for the keys of the page behind, which rest while a dialog is open", () => {
    const tag = play().html().match(/<div[^>]*role="dialog"[^>]*>/)![0];
    expect(tag).toContain('aria-modal="true"');
    expect(tag).toContain(`aria-label="${INTRO.label}"`);
    expect(tag).toContain("data-account-modal");
  });

  it("the page behind is out of reach and does not scroll, until the film is over", () => {
    const f = play();
    expect(feed.hasAttribute("inert")).toBe(true);
    expect(f.layer.hasAttribute("inert")).toBe(false);
    expect(page.documentElement.style).toEqual({ overflow: "hidden", paddingRight: "15px" });
    f.leave();
    expect(feed.hasAttribute("inert")).toBe(false);
    expect(page.documentElement.style).toEqual({ overflow: "", paddingRight: "" });
    expect(keys.size).toBe(0);
  });

  it("the focus goes in, and back to what opened it", () => {
    const opener = new El("BUTTON");
    const f = play({ returnFocusTo: opener as unknown as HTMLElement });
    expect(page.activeElement).toBe(f.layer);
    f.leave();
    expect(page.activeElement).toBe(opener);
  });

  it("the focus goes to the page when nothing opened it", () => {
    const f = play();
    f.leave();
    expect(page.activeElement).toBe(main);
  });

  it("Tab goes round inside it", () => {
    const f = play();
    const tab = (shiftKey: boolean) => f.root().props.onKeyDown({ key: "Tab", shiftKey, currentTarget: f.layer, preventDefault: () => undefined });
    page.activeElement = f.controls[2];
    tab(false);
    expect(page.activeElement).toBe(f.controls[0]);
    tab(true);
    expect(page.activeElement).toBe(f.controls[2]);
  });
});

describe("what a screen reader gets", () => {
  it("the four sentences and the three steps are there from the start, in one list, and the drawn words are not read", () => {
    const f = play();
    const now = heard(f.html());
    expect(now.filter((t) => t.tag === "li").map((t) => t.text)).toEqual(SPOKEN);
    expect(f.html().match(/<li\b/g)).toHaveLength(7);
    expect(now.filter((t) => t.tag !== "li").map((t) => t.text)).toEqual([INTRO.skip]);
    // the film says them as soon as it has the focus
    const list = f.html().match(/<ul[^>]* id="([^"]+)"/)![1];
    expect(f.html()).toContain(`aria-describedby="${list}"`);
  });

  it("on the last scene the buttons come to it, and one short line that says so", () => {
    const f = play();
    const news = () => f.html().match(/<p role="status" class="sr-only">([^<]*)<\/p>/)![1]; // there from the start, or its first words are not read
    for (let i = 0; i < 4; i++) {
      expect(news()).toBe("");
      f.click();
    }
    expect(f.scene()).toBe(5);
    expect(news()).toBe("The film is over. You can choose: Add a PDF, Read the example first, Close.");
    expect(heard(f.html()).map((t) => t.text)).toEqual([...SPOKEN, news(), INTRO.close, INTRO.add, INTRO.example]);
  });

  it("the line names only the buttons that are there", () => {
    const f = play({ example: null });
    for (let i = 0; i < 4; i++) f.click();
    expect(f.html()).toContain(">The film is over. You can choose: Add a PDF, Close.<");
  });
});

describe("the scenes", () => {
  it("give the motion the time that they are on", () => {
    const f = play();
    const time = () => f.html().match(/--time:(\w+)/)![1];
    const seen = [time()];
    for (let i = 0; i < 4; i++) {
      f.click();
      seen.push(time());
    }
    expect(seen).toEqual(["3000ms", "4000ms", "6000ms", "4000ms", "1200ms"]);
  });

  it("are marked for the motion: not come yet, on now, done", () => {
    const f = play();
    expect(f.marks()).toEqual(["now", "none", "none", "none", "none"]);
    f.click();
    f.click();
    expect(f.marks()).toEqual(["done", "done", "now", "none", "none"]);
  });

  it("show their words when they come, and keep them", () => {
    const f = play();
    const drawn = () => INTRO.lines.map((line) => f.html().split(line).length - 2); // once is for the screen reader
    expect(drawn()).toEqual([1, 0, 0, 0]);
    for (let i = 0; i < 4; i++) f.click();
    expect(drawn()).toEqual([1, 1, 1, 1]);
    expect(f.html()).toContain(INTRO.turn);
  });

  it("go on by themselves, and stand while the tab is in the background", () => {
    const f = play();
    expect(f.html()).not.toContain("data-paused");
    f.pass(3000);
    expect(f.scene()).toBe(2);
    f.leave();
    page.visibilityState = "hidden";
    expect(play().html()).toMatch(/role="dialog"[^>]*data-paused/);
  });

  it("wait for a press each when the person wants no motion", () => {
    reduced = true;
    const f = play();
    f.pass(60_000);
    expect(f.scene()).toBe(1);
    f.click();
    f.pass(60_000);
    expect(f.scene()).toBe(2);
  });
});

describe("without motion", () => {
  beforeEach(() => void (reduced = true));
  const news = (f: ReturnType<typeof play>) => f.html().match(/<p role="status" class="sr-only">([^<]*)<\/p>/)![1];
  const buttons = (f: ReturnType<typeof play>) => [...f.html().matchAll(/<button[^>]*>(?:<span>)?([^<]*)/g)].map((m) => m[1]);

  it('"Next" stands beside Skip on the first four scenes, for nothing else says how the film goes on', () => {
    const f = play();
    for (let n = 1; n <= 4; n++) {
      expect([f.scene(), ...buttons(f)]).toEqual([n, INTRO.next, INTRO.skip]);
      f.next();
    }
    expect([f.scene(), ...buttons(f)]).toEqual([5, INTRO.close]);
    expect(f.onClose).not.toHaveBeenCalled();
    reduced = false;
    expect(buttons(play())).toEqual([INTRO.skip]);
  });

  it("and from the first draw on: a quick Tab would come to Skip, and Enter would end the film", () => {
    expect(play().everyButton()[0]).toBe(INTRO.next);
  });

  it("a screen reader hears each new scene, once and politely", () => {
    const f = play();
    const said = [news(f)]; // the first one is told with the film itself
    for (let i = 0; i < 4; i++) {
      f.next();
      said.push(news(f));
    }
    expect(said).toEqual(["", ...INTRO.lines.slice(1), "The film is over. You can choose: Add a PDF, Read the example first, Close."]);
  });

  it("the last scene takes the button away, and the focus stays in the film: not on a button that one more Enter would press, and without the whole text again", () => {
    const f = play();
    for (let i = 0; i < 3; i++) f.next();
    expect(f.html()).toContain("aria-describedby=");
    page.activeElement = page.body; // where the browser leaves it when its button goes
    f.next();
    expect(page.activeElement).toBe(f.layer);
    expect(f.html()).not.toContain("aria-describedby=");
    // but not away from Skip, nor out of another dialog that lies over the film
    const [g, other] = [play(), new El("DIV")];
    page.activeElement = g.controls[0];
    for (let i = 0; i < 4; i++) g.click();
    expect(page.activeElement).toBe(g.controls[0]);
    const h = play();
    for (let i = 0; i < 3; i++) h.click();
    h.layer.setAttribute("inert", "");
    page.activeElement = other;
    h.click();
    expect(page.activeElement).toBe(other);
  });
});

describe("a press", () => {
  it("anywhere, Space or the right arrow goes to the next scene, one for each press, and never past the last", () => {
    const f = play();
    f.click();
    expect(f.scene()).toBe(2);
    expect(f.key(" ").preventDefault).toHaveBeenCalled();
    expect(f.scene()).toBe(3);
    expect(f.key("ArrowRight").preventDefault).toHaveBeenCalled();
    expect(f.scene()).toBe(4);
    for (let i = 0; i < 10; i++) f.key(" ");
    expect(f.scene()).toBe(5);
    expect(f.onClose).not.toHaveBeenCalled();
  });

  it("while another dialog lies over the film the keys are for that one", () => {
    const f = play();
    f.layer.setAttribute("inert", "");
    for (const key of ["Escape", " ", "ArrowRight"]) expect(f.key(key).preventDefault).not.toHaveBeenCalled();
    expect(f.scene()).toBe(1);
    expect(f.onClose).not.toHaveBeenCalled();
    f.layer.removeAttribute("inert");
    f.key("Escape");
    expect(f.onClose).toHaveBeenCalledTimes(1);
  });

  it("a key held down is one press, and a key of the browser's own is none", () => {
    const f = play();
    f.key(" ");
    for (let i = 0; i < 30; i++) expect(f.key(" ", { repeat: true }).preventDefault).toHaveBeenCalled();
    for (const held of ["altKey", "metaKey", "ctrlKey"]) expect(f.key("ArrowRight", { [held]: true }).preventDefault).not.toHaveBeenCalled();
    f.key("ArrowRight", { defaultPrevented: true });
    f.key("x");
    expect(f.scene()).toBe(2);
  });

  it("Escape and Skip end the film, once", () => {
    const f = play();
    f.key("Escape");
    f.key("Escape");
    f.click(f.controls[0]);
    expect(f.onClose).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(401);
    const g = play();
    g.click(g.controls[0]);
    g.click(g.controls[0]);
    expect(g.onClose).toHaveBeenCalledTimes(1);
    expect(g.scene()).toBe(1);
  });

  it("after the end of the film a press reaches nothing on the page for 400 ms: the second of two quick taps on Skip is not for what stands there. A key is", () => {
    for (const ends of [(f: ReturnType<typeof play>) => f.click(f.controls[0]), (f: ReturnType<typeof play>) => f.key("Escape")]) {
      const f = play();
      ends(f);
      f.leave();
      vi.advanceTimersByTime(250);
      expect(pressOn(feed)).toBe(false);
      expect(pressOn(feed, { detail: 0 })).toBe(true);
      vi.advanceTimersByTime(401);
      expect(pressOn(feed)).toBe(true);
      expect(first).toEqual([]);
    }
  });

  it("Space on Skip is a press of Skip: the film does not go on, and the browser presses the button", () => {
    const f = play();
    const down = f.key(" ", { target: f.controls[0] });
    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(f.scene()).toBe(1);
    f.click(f.controls[0]); // what the browser makes of it
    expect(f.onClose).toHaveBeenCalledTimes(1);
    expect(f.scene()).toBe(1);
  });
});

describe("the buttons of the last scene", () => {
  const link = (html: string, label: string) => html.match(new RegExp(`<a[^>]*href="([^"]*)"[^>]*>(?:<span>)?${label}`))?.[1];

  it("lead to the two addresses", () => {
    const f = play();
    expect(link(f.html(), INTRO.add)).toBeUndefined();
    for (let i = 0; i < 4; i++) f.click();
    expect(link(f.html(), INTRO.add)).toBe("/upload");
    expect(link(f.html(), INTRO.example)).toBe("/books/b1/read");
  });

  it("stay as they came: an address that is known later moves nothing under a finger", () => {
    const f = play({ example: null });
    f.click();
    f.again({ example: "/books/b1/read" }); // before the last scene: it is there
    for (let i = 0; i < 3; i++) f.click();
    expect(f.html()).toContain('href="/books/b1/read"');
    f.again({ example: null });
    expect(f.html()).toContain('href="/books/b1/read"');

    const late = play({ example: null });
    for (let i = 0; i < 4; i++) late.click();
    late.again({ example: "/books/b1/read" });
    expect(late.html()).not.toContain(INTRO.example);
  });

  it("the example is not there without an address", () => {
    const f = play({ example: null });
    for (let i = 0; i < 4; i++) f.click();
    expect(f.scene()).toBe(5);
    expect(f.html().match(/<a /g)).toHaveLength(1);
    expect(f.html()).not.toContain(INTRO.example);
  });

  it("take no press in the first 400 ms: it was meant for the scene before", () => {
    const f = play();
    f.pass(3000);
    f.pass(4000);
    f.pass(6000);
    f.pass(4000);
    expect(f.scene()).toBe(5);
    vi.advanceTimersByTime(399);
    expect(f.click(f.controls[1])).toBe(false);
    vi.advanceTimersByTime(401);
    expect(f.click(f.controls[1])).toBe(true);
    expect(f.onClose).not.toHaveBeenCalled(); // the page changes, and the film goes with it
  });

  it("ten taps in a second, on the place where a button comes, press none", () => {
    const f = play();
    const pressed: boolean[] = [];
    for (let i = 0; i < 10; i++) {
      const target = f.scene() === 5 ? f.controls[1] : f.layer;
      const went = f.click(target);
      if (target !== f.layer) pressed.push(went);
      vi.advanceTimersByTime(100);
    }
    expect(f.scene()).toBe(5);
    expect(pressed).toEqual([false, false, false, false, false, false]);
    vi.advanceTimersByTime(401);
    expect(f.click(f.controls[1])).toBe(true);
  });

  it("nor does the finger that lay on the scene before, whatever clock the browser stamps on its press", () => {
    const f = play();
    for (let i = 0; i < 4; i++) f.click();
    for (const timeStamp of [0, 1.7e12]) expect(pressOn(f.controls[1], { timeStamp }), String(timeStamp)).toBe(false);
  });
});

describe("ready", () => {
  /** The pictures that were asked for; the test says how each ends. */
  const asked: { src: string; end: { resolve: () => void; reject: (e: Error) => void } }[] = [];
  beforeEach(() => {
    asked.length = 0;
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode = () => new Promise<void>((resolve, reject) => void asked.push({ src: this.src, end: { resolve, reject } }));
      },
    );
    Object.assign(page, { fonts: { load: async () => [] } });
  });

  it("is when every picture of the film can be drawn", async () => {
    let is = false;
    const all = ready().then(() => (is = true));
    expect(asked.map((a) => a.src)).toEqual(["/page-1.webp", "/page-3.webp", "/page-4.webp", "/page-5.webp"]);
    asked.slice(1).forEach((a) => a.end.resolve());
    await vi.advanceTimersByTimeAsync(0);
    expect(is).toBe(false);
    asked[0].end.resolve();
    await all;
    expect(is).toBe(true);
  });

  it("never comes when one picture fails", async () => {
    const all = ready();
    asked[2].end.reject(new Error("EncodingError"));
    await expect(all).rejects.toThrow("EncodingError");
  });

  it("waits for the lettering too, but a browser that has none of it draws the film all the same", async () => {
    const lettering: ((e: Error) => void)[] = [];
    Object.assign(page, { fonts: { load: () => new Promise((_, reject) => void lettering.push(reject)) } });
    let is = false;
    const all = ready().then(() => (is = true));
    asked.forEach((a) => a.end.resolve());
    await vi.advanceTimersByTimeAsync(0);
    expect(is).toBe(false);
    lettering.forEach((no) => no(new Error("NetworkError")));
    await all;
    expect(is).toBe(true);
  });

  it("waits 1.5 s for the lettering and no longer, also for a browser that never says that a face is lost: the film begins in another one", async () => {
    Object.assign(page, { fonts: { load: () => new Promise(() => undefined) } });
    let is = false;
    void ready().then(() => (is = true));
    asked.forEach((a) => a.end.resolve());
    await vi.advanceTimersByTimeAsync(1499);
    expect(is).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(is).toBe(true);
    // and it leaves no time running when the lettering is there
    Object.assign(page, { fonts: { load: async () => [] } });
    const before = vi.getTimerCount();
    const all = ready();
    asked.slice(4).forEach((a) => a.end.resolve());
    await all;
    expect(vi.getTimerCount()).toBe(before);
  });
});

describe("the files of the film", () => {
  it("shows its own style, from its first draw and inside itself: no film without it, and nothing of it is left when the film is gone", () => {
    const f = play();
    expect(f.whole()).toMatch(/^<div [^>]*role="dialog"[^>]*><style>/);
    for (const n of [1, 2, 3, 4, 5]) {
      expect(f.whole().split("<style")).toHaveLength(2);
      expect(f.whole()).toContain(`<style>${FILM_STYLE}</style>`);
      expect(f.scene()).toBe(n);
      const known = new Set(Object.values<string>(styles));
      for (const name of f.html().match(/introfilm-[\w-]+/g)!) expect(known, name).toContain(name);
      f.key("ArrowRight");
    }
  });

  const read = (path: string) => readFileSync(resolve(__dirname, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  /** The colours a rule sets: name and value. */
  const colours = (rule: string) => new Map([...rule.matchAll(/(--app-[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
  const rule = (css: string, selector: string) => css.slice(css.indexOf(`${selector} {`)).split("}")[0];

  it("the film is light at night too: it sets every colour that it, its buttons and its dots use and that the night changes", () => {
    const tokens = read("../../app/tokens.css");
    const [day, night] = [colours(rule(tokens, ":root")), colours(rule(tokens, ':root[data-theme="dark"]'))];
    const film = read("film.module.css");
    const own = new Map([...colours(rule(film, "\n.film")), ...colours(rule(read("cover.module.css"), ".paper"))]);
    const used = new Set([film, read("../ui/Button.module.css"), rule(read("../ui/motifs.module.css"), ".tone")].flatMap((css) => [...css.matchAll(/var\((--app-[\w-]+)/g)].map(([, name]) => name)));
    const changing = [...used].filter((name) => night.has(name));
    expect(changing.length).toBeGreaterThan(8);
    expect(Object.fromEntries(changing.map((name) => [name, own.get(name)]))).toEqual(Object.fromEntries(changing.map((name) => [name, day.get(name)])));
  });

  it("the cover before the film and the film lie on one paper: its colour, its place and its layer are written once", () => {
    const [film, cover] = [read("film.module.css"), read("cover.module.css")];
    const paper = rule(cover, ".paper");
    for (const said of ["position: fixed;", "inset: 0;", "z-index: 100;", "background: var(--app-paper);", "color-scheme: light;"]) expect(paper).toContain(said);
    expect(rule(cover, "\n.cover")).toContain("composes: paper;");
    const own = rule(film, "\n.film");
    expect(own).toContain('composes: paper from "./cover.module.css";');
    expect(own).not.toMatch(/(^|[;\s])(position|inset|z-index|background|color-scheme|--app-paper):/);
  });

  it("on the wide page a new scene comes from the left edge of its own panel, and at no moment lies over the panel before", () => {
    const film = read("film.module.css");
    const wide = film.slice(film.indexOf("@media (min-width: 821px) and (min-height: 560px) {"));
    expect(rule(wide, "\n  .panel")).toMatch(/--from: var\(--panel-from\);[^}]*clip-path: var\(--panel-cut\);/);
    expect(film).toMatch(/@keyframes wipe \{ from \{ clip-path: var\(--from\); \} \}/);
    const styles = [...play().html().matchAll(/style="([^"]*--panel-cut[^"]*)"/g)].map((m) => m[1]);
    expect(styles).toHaveLength(5);
    for (const style of styles) {
      const corners = (name: string) => [...(style.match(new RegExp(`${name}:polygon\\(([^)]*)\\)`))?.[1] ?? "").matchAll(/(-?[\d.]+)% (-?[\d.]+)%/g)].map(([, x, y]) => [+x, +y]);
      const [from, cut] = [corners("--panel-from"), corners("--panel-cut")];
      expect([from.length, cut.length]).toEqual([4, 4]);
      for (let t = 0; t <= 1; t += 0.05) {
        const at = from.map(([x, y], i) => [x + (cut[i][0] - x) * t, y + (cut[i][1] - y) * t]);
        // inside: on the right hand of each edge, going round clockwise
        for (const [x, y] of at) cut.forEach(([ax, ay], i) => {
          const [bx, by] = cut[(i + 1) % 4];
          expect((bx - ax) * (y - ay) - (by - ay) * (x - ax), `${style} at ${t}`).toBeGreaterThanOrEqual(-0.01);
        });
      }
    }
  });

  it("the pictures weigh 130 kB at most, together", () => {
    const art = resolve(__dirname, "art");
    expect(readdirSync(art).reduce((sum, name) => sum + statSync(resolve(art, name)).size, 0)).toBeLessThanOrEqual(130_000);
  });
});
