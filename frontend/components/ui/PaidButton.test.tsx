import { createElement, Fragment, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./Button";
import type { ButtonProps } from "./Button";
import { PaidButton, PaidLineCover, PaidLineSlot, PaidLineText, type PaidButtonProps } from "./PaidButton";

const AGAIN = "Press again to generate the manga.";

describe("PaidButton's props (checked by tsc: the test files ending in .tsx are type-checked)", () => {
  it("take no href: a paid button is a <button>, never a link", () => {
    // href is there only as `never`: nothing but undefined fits it
    type Href = PaidButtonProps["href"];
    const onlyUndefined: [Href] extends [undefined] ? true : false = true;
    // @ts-expect-error a paid button takes no href
    const props: PaidButtonProps = { again: AGAIN, children: "Generate manga", href: "/elsewhere" };
    expect(onlyUndefined).toBe(true);
    expect(props.again).toBe(AGAIN);
  });

  it("take no href through a spread of the kit Button's props either (the kit would render a link, with no guard)", () => {
    const kit: ButtonProps = { children: "Generate manga", href: "/elsewhere" };
    // @ts-expect-error a paid button takes no href, also when it comes in a spread of ButtonProps
    const spread = <PaidButton {...kit} again={AGAIN} />;
    expect(isValidElement(spread)).toBe(true);
  });
});
const html = (props: PaidButtonProps) => renderToStaticMarkup(createElement(PaidButton, props));
const text = (markup: string) => markup.replace(/<[^>]+>/g, "");

type El = ReactElement<Record<string, unknown>>;

/** Renders PaidButton inside a probe component and returns what it builds: the kit Button element and the line's region. */
function parts(props: PaidButtonProps): { button: El; region: El } {
  let out: unknown = null;
  function Probe() {
    out = PaidButton(props);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (!isValidElement(out) || out.type !== Fragment) throw new Error("PaidButton did not return a fragment");
  const kids = (out as El).props.children as ReactNode[];
  const [button, region] = kids as El[];
  return { button, region };
}

/** What the kit Button builds from the props PaidButton hands it (the real <button>, or the wrapper with the reason). */
function built(props: Record<string, unknown>): El {
  let out: unknown = null;
  function Probe() {
    out = Button(props as unknown as ButtonProps);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (!isValidElement(out)) throw new Error("Button did not return an element");
  return out as El;
}

const HANDLERS = ["onClick", "onPointerDown", "onPointerCancel", "onPointerLeave", "onKeyDown"];

describe("PaidButton (static render: the server render and the first client render)", () => {
  it("is the kit Button with data-paid=\"wait\", then an empty polite status region; no line yet", () => {
    const out = html({ variant: "primary", size: "lg", again: AGAIN, onClick: () => undefined, children: "Generate manga" });
    expect(out.match(/<button /g)?.length).toBe(1);
    expect(out).toContain('data-paid="wait"');
    expect(out).toMatch(/<span role="status"[^>]*><\/span>$/);
    expect(text(out)).toBe("Generate manga");
    expect(out).not.toContain("again");
    expect(out).not.toContain("Press again");
  });

  it("the button's markup is exactly the kit Button's, with data-paid", () => {
    // the kit's props without href: what a paid button takes (a spread of ButtonProps itself is refused, see above)
    const props: Omit<ButtonProps, "href"> = { variant: "primary", size: "lg", className: "cta", fullWidth: true, children: "Generate manga" };
    const out = html({ ...props, again: AGAIN });
    const kit = renderToStaticMarkup(createElement(Button, { ...props, "data-paid": "wait" } as ButtonProps));
    expect(out.startsWith(kit)).toBe(true);
    expect(out.slice(kit.length)).toMatch(/^<span role="status"[^>]*><\/span>$/);
  });

  it("passes every prop through to the kit Button unchanged (only the press handlers are wrapped, and data-paid added)", () => {
    const icon = createElement("svg", { "data-icon": "" });
    const props: PaidButtonProps = {
      variant: "primary",
      size: "lg",
      className: "cta",
      iconStart: icon,
      fullWidth: true,
      loading: false,
      accessibleName: "Generate manga: starting",
      disabled: false,
      why: undefined,
      "aria-describedby": "choice-total",
      type: "button",
      id: "gen",
      title: "a title",
      children: "Generate manga",
      again: AGAIN,
      onClick: () => undefined,
    };
    const { button } = parts(props);
    expect(button.type).toBe(Button);
    const { again: _again, onClick: _onClick, ...rest } = props;
    void _again;
    void _onClick;
    for (const [k, v] of Object.entries(rest)) expect(button.props[k], k).toBe(v);
    expect(button.props["data-paid"]).toBe("wait");
    for (const h of HANDLERS) expect(typeof button.props[h], h).toBe("function");
    // nothing else is added
    const extra = Object.keys(button.props).filter((k) => !(k in rest) && !HANDLERS.includes(k) && k !== "data-paid");
    expect(extra).toEqual([]);
    expect("again" in button.props).toBe(false);
  });

  it("a caller's own press handlers still run (the guard wraps them, it does not drop them)", () => {
    const calls: string[] = [];
    const { button } = parts({
      again: AGAIN,
      children: "Retry failed pages",
      onPointerDown: () => calls.push("down"),
      onPointerCancel: () => calls.push("cancel"),
      onPointerLeave: () => calls.push("leave"),
      onKeyDown: () => calls.push("key"),
    });
    const ev = { isPrimary: false, button: 2, buttons: 0, key: "a", repeat: false, type: "x", preventDefault: () => undefined, currentTarget: null };
    for (const h of ["onPointerDown", "onPointerCancel", "onPointerLeave", "onKeyDown"]) (button.props[h] as (e: unknown) => void)(ev);
    expect(calls).toEqual(["down", "cancel", "leave", "key"]);
  });

  it("off (disabled) or busy (loading): the kit's off button, which has no click handler at all, as before", () => {
    for (const off of [{ disabled: true }, { loading: true }]) {
      const { button } = parts({ variant: "primary", again: AGAIN, onClick: () => undefined, children: "Generate manga", ...off });
      const el = built(button.props);
      expect(el.type).toBe("button");
      expect(el.props.onClick).toBeUndefined();
      expect(el.props["aria-disabled"]).toBe(true);
    }
    // with a reason: the reason is written beside the button, and the button inside still has no click handler
    const withWhy = html({ variant: "primary", again: AGAIN, disabled: true, why: "No section chosen", onClick: () => undefined, children: "Generate manga" });
    expect(withWhy).toContain("No section chosen");
    expect(withWhy).toContain('aria-disabled="true"');
    expect(withWhy).toContain('data-paid="wait"');
    const { button } = parts({ variant: "primary", again: AGAIN, disabled: true, why: "No section chosen", onClick: () => undefined, children: "Generate manga" });
    const wrap = built(button.props);
    expect(wrap.type).toBe("span");
    const inner = (wrap.props.children as El[])[0];
    expect(inner.type).toBe("button");
    expect(inner.props.onClick).toBeUndefined();
  });

  it("busy keeps the hook name; the line never goes inside the button, so its name keeps \"Generate manga\"", () => {
    const out = html({ variant: "primary", loading: true, accessibleName: "Generate manga: starting", again: AGAIN, onClick: () => undefined, children: "Starting" });
    expect(out).toContain('aria-label="Generate manga: starting"');
    expect(out).toContain('aria-busy="true"');
    const button = out.slice(0, out.indexOf("</button>"));
    expect(button).not.toContain("Press again");
  });

  it("the status region is polite (role=status), empty at first, and takes no room", () => {
    const { region } = parts({ again: AGAIN, children: "Try again" });
    expect(region.type).toBe("span");
    expect(region.props.role).toBe("status");
    expect(region.props.children).toBe("");
    expect(String(region.props.className)).toMatch(/hidden/);
  });
});

describe("PaidLineSlot, PaidLineText, PaidLineCover (where a slot shows the line)", () => {
  it("a slot renders its own content with no line at first; the button's region is there, empty", () => {
    const out = renderToStaticMarkup(
      createElement(PaidLineSlot, {
        children: (line: string | null) =>
          createElement(
            Fragment,
            null,
            createElement("p", { "aria-hidden": "true" }, line ?? "The plan is ready. 8 pages."),
            createElement(PaidButton, { variant: "primary", size: "sm", again: "Press again to draw the pages.", children: "Draw the pages" }),
          ),
      }),
    );
    expect(out).toContain("The plan is ready. 8 pages.");
    expect(out).toContain('data-paid="wait"');
    expect(out).toMatch(/<span role="status"[^>]*><\/span>$/);
    expect(out).not.toContain("Press again");
  });

  it("PaidLineText: the line in a slot, hidden from assistive technology (the button's region says it)", () => {
    const out = renderToStaticMarkup(createElement(PaidLineText, null, "Press again to draw this page again."));
    expect(out).toMatch(/^<span aria-hidden="true" class="[^"]*">Press again to draw this page again\.<\/span>$/);
  });

  it("PaidLineCover: no line, only its content; with the line, the line over the content (data-line)", () => {
    const content = createElement("div", { id: "choice-total" }, "10,730 of 17,500 words");
    const none = renderToStaticMarkup(createElement(PaidLineCover, { line: null, children: content }));
    expect(none).toContain("10,730 of 17,500 words");
    expect(none).not.toContain("data-line");
    expect(none).not.toContain("Press again");
    const shown = renderToStaticMarkup(createElement(PaidLineCover, { line: AGAIN, children: content }));
    expect(shown).toContain("data-line");
    expect(shown).toContain("10,730 of 17,500 words");
    expect(shown).toContain(`<span aria-hidden="true"`);
    expect(shown).toContain(AGAIN);
    // nothing to cover and no line: an empty box (CSS :empty hides it, so the bar is as before)
    expect(renderToStaticMarkup(createElement(PaidLineCover, { line: null, children: null }))).toMatch(/^<div class="[^"]*"><\/div>$/);
  });
});
