import { createElement, isValidElement } from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./Button";
import type { ButtonProps } from "./Button";

const html = (props: ButtonProps) => renderToStaticMarkup(createElement(Button, props));

/** Renders Button inside a probe component and returns the element it builds, so its props can be read. */
function element(props: ButtonProps): ReactElement<Record<string, unknown>> {
  let out: unknown = null;
  function Probe() {
    out = Button(props);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (!isValidElement(out)) throw new Error("Button did not return an element");
  return out as ReactElement<Record<string, unknown>>;
}

describe("Button", () => {
  it("with an href is one link whose text is the label", () => {
    const out = html({ variant: "primary", href: "/x", children: "Start reading" });
    expect(out.match(/<a /g)?.length).toBe(1);
    expect(out).not.toContain("<button");
    expect(out).toContain('href="/x"');
    expect(out.replace(/<[^>]+>/g, "")).toBe("Start reading");
  });

  it("a link is fetched ahead as Next does it, unless it says that it must not be", () => {
    expect(element({ href: "/x", children: "Read" }).props.prefetch).toBeUndefined();
    expect(element({ href: "/x", prefetch: false, children: "Read" }).props.prefetch).toBe(false);
  });

  it("off: aria-disabled, still focusable, and no click handler", () => {
    const onClick = () => {
      throw new Error("an off button must not be clickable");
    };
    const out = html({ variant: "primary", disabled: true, onClick, children: "Generate manga" });
    expect(out).toContain('aria-disabled="true"');
    expect(out).not.toMatch(/\sdisabled=""/);
    expect(out).toContain('type="button"');
    const el = element({ variant: "primary", disabled: true, onClick, children: "Generate manga" });
    expect(el.type).toBe("button");
    expect(el.props["aria-disabled"]).toBe(true);
    expect(el.props.onClick).toBeUndefined();
  });

  it("off with an href is a button, not a link", () => {
    const out = html({ variant: "primary", href: "/x", disabled: true, children: "Read" });
    expect(out).not.toContain("<a ");
    expect(out).toContain('aria-disabled="true"');
  });

  it("busy keeps the hook name and is off", () => {
    const out = html({ variant: "primary", loading: true, accessibleName: "Generate manga: starting", children: "Starting" });
    expect(out).toContain('aria-label="Generate manga: starting"');
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain(">Starting<");
  });

  it("on: keeps its click handler and has no aria-disabled", () => {
    const onClick = () => undefined;
    const el = element({ variant: "secondary", onClick, children: "Stop drawing" });
    expect(el.props.onClick).toBe(onClick);
    expect(el.props["aria-disabled"]).toBeUndefined();
  });
});
