import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, stage } from "@/lib/testing/stage";
import { BackKeeper } from "./BackKeeper";

const route = vi.hoisted(() => ({ path: "/settings" }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ usePathname: () => route.path }));

describe("a link within the page, and Back", () => {
  type Hear = () => void;
  const heard = { popstate: new Set<Hear>(), click: new Set<Hear>() };
  const on = (type: string, run: Hear) => void heard[type as keyof typeof heard]?.add(run);
  const off = (type: string, run: Hear) => void heard[type as keyof typeof heard]?.delete(run);
  const fire = (type: keyof typeof heard) => heard[type].forEach((run) => run());
  const history = { state: null as unknown, replaceState: (state: unknown) => void (history.state = state) };
  const location = { pathname: "" };
  /** The page of this address is on the screen, and Next has written what it needs to come back to it. */
  const show = (s: { draw: () => void } | null, path: string, state: unknown) => {
    route.path = location.pathname = path;
    history.state = state;
    s?.draw();
  };
  /** The browser follows a plain # link: a new step without a state, and it says so. */
  const jump = () => {
    fire("click");
    history.state = null;
    fire("popstate");
  };
  beforeEach(() => {
    const page = emptyPage({ window: { history, location, addEventListener: on, removeEventListener: off }, document: { addEventListener: on, removeEventListener: off } });
    vi.stubGlobal("window", page.window);
    vi.stubGlobal("document", page.document);
    Object.values(heard).forEach((all) => all.clear());
    return () => vi.unstubAllGlobals();
  });

  it("the new step gets the state of the page it is on, as it is at the press", () => {
    show(null, "/settings", { tree: "settings", notice: true });
    stage(BackKeeper, {});
    history.state = { tree: "settings" }; // the notice was closed since
    jump();
    expect(history.state).toEqual({ tree: "settings" });
  });
  it("also after a move to another page, and when the address was changed by hand", () => {
    show(null, "/settings", { tree: "settings" });
    const s = stage(BackKeeper, {});
    show(s, "/feed", { tree: "feed" });
    history.state = null;
    fire("popstate");
    expect(history.state).toEqual({ tree: "feed" });
  });
  it("a step that has a state keeps it, and one of another page is not given this one's", () => {
    show(null, "/settings", { tree: "settings" });
    const s = stage(BackKeeper, {});
    history.state = { tree: "before" };
    fire("popstate");
    expect(history.state).toEqual({ tree: "before" });
    location.pathname = "/feed";
    history.state = null;
    fire("popstate");
    expect(history.state).toBeNull();
    s.leave();
    expect([heard.click.size, heard.popstate.size]).toEqual([0, 0]);
  });
});
