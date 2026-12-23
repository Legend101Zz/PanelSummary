import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, stage } from "@/lib/testing/stage";
import { IconButton } from "@/components/ui";
import { ReportDialog } from "@/components/report/ReportDialog";
import { CardMenu, type CardMenuProps } from "./CardMenu";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));

let outside: ((e: unknown) => void) | undefined;
beforeEach(() => {
  const page = emptyPage({ document: { addEventListener: (name: string, run: (e: unknown) => void) => void (name === "pointerdown" && (outside = run)), removeEventListener: () => void (outside = undefined), querySelector: () => null } });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  return () => vi.unstubAllGlobals();
});

const key = (name: string) => ({ key: name, preventDefault: vi.fn(), stopPropagation: vi.fn() });

function menu(over: Partial<CardMenuProps> = {}) {
  const focused: string[] = [];
  const props: CardMenuProps = { bookId: "b1", onGone: vi.fn(), ...over };
  const s = stage(CardMenu, props, [], (el) => ({ focus: () => focused.push(el.type as string), contains: (t: unknown) => t === "inside", querySelector: (what: string) => ({ focus: () => focused.push(what) }) }));
  const item = () => s.all("button").find((b) => b.props.role === "menuitem");
  return {
    ...s,
    given: props,
    focused,
    item,
    button: () => s.props(IconButton)!,
    open: () => (s.props(IconButton)!.onClick!({} as never), s.draw()),
    press: (name: string) => {
      const e = key(name);
      const root = s.all("div").find((d) => d.props.onKeyDown)!;
      (root.props.onKeyDown as (e: unknown) => void)(e);
      s.draw();
      return e;
    },
  };
}

describe("the menu of a manga", () => {
  it("is a button with a name, and closed", () => {
    const m = menu();
    expect(m.button()).toMatchObject({ label: "More about this manga", expanded: false, "aria-haspopup": "menu" });
    expect(m.item()).toBeUndefined();
  });

  it("opens on a press (also Enter and Space, which press a button) and on the down arrow, with the focus on its item", () => {
    const pressed = menu();
    pressed.open();
    const arrow = menu();
    expect(arrow.press("ArrowDown").preventDefault).toHaveBeenCalled();
    for (const m of [pressed, arrow]) {
      expect(m.button().expanded).toBe(true);
      expect(JSON.stringify(m.item()!.props.children)).toContain("Report this manga");
      expect(m.focused).toEqual(["[role=menuitem]"]);
    }
  });

  it("closed, the other keys are the page's", () => {
    const m = menu();
    for (const name of ["ArrowUp", "ArrowLeft", "ArrowRight", "Escape", "Tab"]) expect(m.press(name).preventDefault, name).not.toHaveBeenCalled();
  });

  it("open, the keys that would move the page do not leave it", () => {
    const m = menu();
    m.open();
    for (const name of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]) {
      expect(m.press(name).preventDefault, name).toHaveBeenCalled();
      expect(m.button().expanded, name).toBe(true);
    }
  });

  it("Escape closes it and goes back to its button; so does Tab, which then goes on from there", () => {
    const m = menu();
    m.open();
    expect(m.press("Escape").preventDefault).toHaveBeenCalled();
    expect([m.button().expanded, m.focused.at(-1)]).toEqual([false, "button"]);
    m.open();
    expect(m.press("Tab").preventDefault).not.toHaveBeenCalled();
    expect([m.button().expanded, m.focused.at(-1)]).toEqual([false, "button"]);
  });

  it("a press beside it closes it, one in it does not", () => {
    const m = menu();
    m.open();
    outside!({ target: "inside" });
    m.draw();
    expect(m.button().expanded).toBe(true);
    outside!({ target: "elsewhere" });
    m.draw();
    expect(m.button().expanded).toBe(false);
  });

  it("closes when its card leaves the screen", () => {
    const m = menu({ current: true });
    m.open();
    m.again({ ...m.given, current: false });
    expect(m.button().expanded).toBe(false);
    m.again({ ...m.given, current: true });
    expect(m.button().expanded).toBe(false);
  });

  it("its item opens the report of this manga, and the page hears when that manga is gone", () => {
    const m = menu();
    m.open();
    (m.item()!.props.onClick as () => void)();
    m.draw();
    expect(m.button().expanded).toBe(false);
    const props = m.props(ReportDialog)!;
    expect(props).toMatchObject({ bookId: "b1", closing: false });
    props.onClose(false);
    m.draw();
    expect(m.given.onGone).not.toHaveBeenCalled();
    props.onClose(true);
    expect(m.given.onGone).toHaveBeenCalledTimes(1);
  });
});
