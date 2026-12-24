import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "film.module.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

interface Rule {
  /** The selector, or the step of a movement. */
  name: string;
  body: string;
  /** What it stands in: "@media …", "@keyframes …" or "". */
  within: string;
}
/** Every rule of the file, with what it stands in. */
function rules(text: string, within = ""): Rule[] {
  const out: Rule[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    const name = text.slice(from, i).trim().replace(/\s+/g, " ");
    let depth = 1;
    let end = i + 1;
    for (; depth; end++) depth += text[end] === "{" ? 1 : text[end] === "}" ? -1 : 0;
    const body = text.slice(i + 1, end - 1);
    if (name.startsWith("@")) out.push(...rules(body, name));
    else out.push({ name, body, within });
    from = end;
    i = end - 1;
  }
  return out;
}
const all = rules(css);
const steps = all.filter((r) => r.within.startsWith("@keyframes "));
const styles = all.filter((r) => !r.within.startsWith("@keyframes "));
const declared = (body: string) => body.split(";").map((d) => d.trim()).filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")).trim(), d.slice(d.indexOf(":") + 1).trim()]);
/** The selectors of a rule, one by one: a comma inside brackets separates nothing here. */
const selectors = (name: string) => name.split(/,(?![^(]*\))/).map((s) => s.trim());

describe("the motion of the film", () => {
  it("is found by this test", () => {
    expect(new Set(steps.map((r) => r.within)).size).toBeGreaterThan(12);
    expect(styles.filter((r) => /(^|[;\s])animation:/.test(r.body)).length).toBeGreaterThan(20);
  });

  it("is only on the scene that is on now", () => {
    const moving = styles.filter((r) => declared(r.body).some(([prop, value]) => /^(animation|transition)/.test(prop) && !/^none !important$|^paused !important$/.test(value)));
    for (const { name } of moving) for (const s of selectors(name)) expect(s).toContain('[data-play="now"]');
    expect(css).not.toMatch(/\btransition(-\w+)?:/);
  });

  it("says where a thing comes from, never where it ends: that is its style, which is the finished picture", () => {
    for (const { name, within } of steps) for (const at of selectors(name)) expect(`${within}: ${at}`).not.toMatch(/: (to|100(\.0+)?%)$/);
    expect(css).not.toMatch(/animation[^;}]*\b(forwards|both|infinite|alternate|reverse)\b/);
  });

  it("moves nothing but transform, opacity and clip-path", () => {
    const moved = new Set(steps.flatMap((r) => declared(r.body).map(([prop]) => prop)));
    expect([...moved].sort()).toEqual(["animation-timing-function", "clip-path", "opacity", "transform"]);
  });

  it("stands while the tab is in the background, and is not there in a scene that is done or for a person who wants none", () => {
    const has = (within: string, name: string, body: string) => styles.some((r) => r.within === within && r.name === name && r.body.trim() === body);
    expect(has("", ".film[data-paused] *", "animation-play-state: paused !important;")).toBe(true);
    expect(has("", '.film [data-play="done"], .film [data-play="done"] *', "animation: none !important;")).toBe(true);
    expect(has("@media (prefers-reduced-motion: reduce)", ".film *", "animation: none !important;")).toBe(true);
  });

  it("every movement that a rule names is in the file, and every one in the file is used", () => {
    const names = new Set(steps.map((r) => r.within.replace("@keyframes ", "")));
    const used = new Set(styles.flatMap((r) => declared(r.body).filter(([prop]) => prop === "animation").flatMap(([, value]) => value.split(/,(?![^(]*\))/).map((one) => one.trim().split(/\s+/)[0]))));
    used.delete("none");
    expect([...used].sort()).toEqual([...names].sort());
  });

  it("the art comes behind the nib: at every step the pen stands where the inked part ends", () => {
    const of = (name: string) => steps.filter((r) => r.within === `@keyframes ${name}`).flatMap((r) => selectors(r.name).map((at) => ({ at: at === "from" ? 0 : parseFloat(at), body: r.body })));
    const [pen, art] = [of("pen"), of("art")];
    // the nib in % of the page: it rests at 51, 71, and the pen is 30 % of the page broad and 43.33 % high (.pen, and the drawing's 120 x 260)
    const nib = (body: string) => {
      const [, x, y] = body.match(/translate\((-?[\d.]+)%, (-?[\d.]+)%\)/)!;
      return { x: 51 + +x * 0.3, y: 71 + +y * 0.4333 };
    };
    const drawing = art.filter((s) => s.at > 28);
    expect(drawing.length).toBeGreaterThan(12);
    for (const { at, body } of drawing) {
      const corners = [...body.matchAll(/(-?[\d.]+)% (-?[\d.]+)%/g)].map(([, x, y]) => ({ x: +x, y: +y }));
      const tip = nib(pen.find((s) => s.at === at)!.body);
      const nearest = Math.min(...corners.map((c) => Math.hypot(c.x - tip.x, c.y - tip.y)));
      expect(nearest, `at ${at}%`).toBeLessThan(0.5);
      expect(Math.max(...corners.map((c) => c.y)), `at ${at}%`).toBeLessThan(tip.y + 0.5);
    }
  });
});
