/**
 * For tests: a component's own hooks without a page. The unit tests render on the server, where no effect runs and no press happens. On a stage the
 * component runs as a function: its state is kept, its effects run, and what it draws can be read as elements, with the props it gives to each
 * part. The parts themselves are not run. A test file that uses it replaces React's hooks first:
 *
 *   vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
 *
 * Off the stage (renderToStaticMarkup in the same file) every hook is React's own.
 */
import type { Context, ReactElement, ReactNode } from "react";

type Fn = (...args: never[]) => unknown;
type Undo = (() => void) | void;
interface Actor {
  cells: unknown[];
  at: number;
  /** A state changed since the last run. */
  dirty: boolean;
  due: (() => void)[];
  contexts: Map<unknown, unknown>;
}
/** The component that runs now. */
let on: Actor | null = null;

const same = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
/** The place of this hook in the component, filled the first time. */
function cell<T extends object>(make: (a: Actor) => T): T {
  const a = on!;
  const i = a.at++;
  a.cells[i] ??= make(a);
  return a.cells[i] as T;
}

const useState = (first?: unknown) => {
  const c = cell((a) => {
    const made = { value: typeof first === "function" ? (first as () => unknown)() : first, set: (_: unknown) => undefined as void };
    made.set = (next) => {
      const value = typeof next === "function" ? (next as (v: unknown) => unknown)(made.value) : next;
      if (Object.is(value, made.value)) return;
      made.value = value;
      a.dirty = true;
    };
    return made;
  });
  return [c.value, c.set];
};
const useMemo = (make: () => unknown, deps?: unknown[]) => {
  const c = cell(() => ({ value: undefined as unknown, deps: undefined as unknown[] | undefined, made: false }));
  if (!c.made || !same(c.deps, deps)) Object.assign(c, { value: make(), deps, made: true });
  return c.value;
};
const useEffect = (run: () => Undo, deps?: unknown[]) => {
  const c = cell(() => ({ deps: undefined as unknown[] | undefined, undo: undefined as Undo, ran: false }));
  if (c.ran && same(c.deps, deps)) return;
  on!.due.push(() => {
    c.undo?.();
    Object.assign(c, { undo: run(), deps, ran: true });
  });
};
let ids = 0;
const HOOKS: Record<string, Fn> = {
  useState,
  useMemo,
  useCallback: (fn: unknown, deps?: unknown[]) => useMemo(() => fn, deps),
  useRef: (current: unknown) => cell(() => ({ current })),
  useEffect,
  useLayoutEffect: useEffect,
  useId: () => cell(() => ({ id: `:stage${ids++}:` })).id,
  useSyncExternalStore: (_: unknown, now: () => unknown) => now(),
  useContext: (c: { _currentValue: unknown }) => (on!.contexts.has(c) ? on!.contexts.get(c) : c._currentValue),
};

/** React with its hooks replaced while a component is on the stage. */
export function staged<R extends object>(real: R): R {
  const mine = Object.fromEntries(Object.entries(HOOKS).map(([name, hook]) => [name, (...args: never[]) => (on ? hook(...args) : (real as Record<string, Fn>)[name](...args))]));
  return { ...real, ...mine };
}

const isElement = (x: unknown): x is ReactElement<Record<string, unknown>> => !!x && typeof x === "object" && "$$typeof" in x && "props" in x;
/** Every element that was drawn, also those handed on in a prop (a frame's `shelf`), in the order of the page. */
function elements(tree: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!isElement(tree)) return [];
  return [tree, ...Object.values(tree.props).flatMap(elements)];
}

/** The drawn elements that have this prop. */
export const elementsWith = (tree: unknown, prop: string) => elements(tree).filter((e) => e.props[prop] !== undefined);

/** `nodes`: what stands for an element of the page that the component holds a ref to (it has none here), such as { focus() {} }. */
export function stage<P>(Component: (props: P) => ReactNode, props: P, contexts: [Context<never> | Context<unknown> | object, unknown][] = [], nodes: (el: ReactElement<Record<string, unknown>>) => object | null = () => null) {
  const actor: Actor = { cells: [], at: 0, dirty: false, due: [], contexts: new Map(contexts) };
  let tree: ReactNode = null;
  const shown: ReactNode[] = [];
  const draw = () => {
    for (let n = 0; n < 60; n++) {
      Object.assign(actor, { at: 0, dirty: false, due: [] });
      on = actor;
      try {
        tree = Component(props);
      } finally {
        on = null;
      }
      if (!actor.dirty) {
        shown.push(tree);
        for (const el of elements(tree)) {
          const ref = typeof el.type === "string" ? el.props.ref : el.props.boxRef; // Notice hands its boxRef on to its box
          if (ref) (ref as { current: unknown }).current = nodes(el);
        }
        actor.due.forEach((run) => run());
      }
      if (!actor.dirty) return;
    }
    throw new Error("The component never came to rest.");
  };
  draw();
  const all = (type: unknown) => elements(tree).filter((e) => e.type === type);
  return {
    /** What it drew last. */
    tree: () => tree,
    all,
    /** The props of this part in every draw that reached the page, the first one first: also in one that an effect replaced at once. */
    history: <Q>(type: (props: Q) => ReactNode): Q[] => shown.flatMap((t) => elements(t).filter((e) => e.type === type).map((e) => e.props as Q)),
    /** The props of the one element of this type; undefined when it is not drawn. */
    props: <Q>(type: (props: Q) => ReactNode): Q | undefined => all(type)[0]?.props as Q | undefined,
    /** Let requests that were answered report, and draw what they changed. */
    async settle() {
      for (let n = 0; n < 6; n++) {
        await new Promise((r) => setTimeout(r, 0));
        if (actor.dirty) draw();
      }
    },
    draw,
    /** It is taken off the page: its effects are undone, and its refs hold nothing. */
    leave() {
      for (const c of actor.cells as { undo?: Undo }[]) c.undo?.();
      for (const el of elements(tree)) if (typeof el.type === "string" && el.props.ref) (el.props.ref as { current: unknown }).current = null;
    },
    /** The parent gives it other props, or another person is here. */
    again(next: P, others: [object, unknown][] = []) {
      props = next;
      others.forEach(([c, value]) => actor.contexts.set(c, value));
      draw();
    },
  };
}

/** For `emptyPage({ window: addressed(...) })`: a window at this path, whose address changes with history.replaceState, and whose timers wait for `later()`, which
 * runs those that were set for at most this long. */
export function addressed(at: string) {
  const timers = new Map<number, { run: () => void; ms: number }>();
  let last = 0;
  const location = { pathname: "", search: "", hash: "", href: "" };
  const go = (to: string) => {
    const { pathname, search, hash, href } = new URL(to, "http://site.test");
    Object.assign(location, { pathname, search, hash, href });
  };
  go(at);
  return {
    location,
    go,
    later: (ms = Infinity) => [...timers].filter(([, t]) => t.ms <= ms).forEach(([id, t]) => (timers.delete(id), t.run())),
    history: { state: null, replaceState: (_: unknown, __: string, to?: string | URL) => void (to && go(String(to))) },
    setTimeout: (run: () => void, ms = 0) => (timers.set(++last, { run, ms }), last),
    clearTimeout: (id: number) => void timers.delete(id),
  };
}

/** A window and a document that hold nothing and do nothing, for vi.stubGlobal. `over` replaces what a test looks at. */
export function emptyPage(over: { window?: object; document?: object } = {}) {
  const nothing = () => undefined;
  const heard = { addEventListener: nothing, removeEventListener: nothing };
  const root = { style: {}, clientWidth: 1440, getAttribute: () => null, setAttribute: nothing };
  return {
    window: {
      ...heard,
      innerWidth: 1440,
      innerHeight: 900,
      scrollY: 0,
      location: { href: "http://site.test/", hostname: "site.test", hash: "" },
      history: { replaceState: nothing },
      setTimeout: () => 0,
      clearTimeout: nothing,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: nothing,
      matchMedia: () => ({ matches: false, ...heard }),
      ...over.window,
    },
    document: { ...heard, title: "", visibilityState: "visible", activeElement: null, body: {}, documentElement: root, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, ...over.document },
  };
}
