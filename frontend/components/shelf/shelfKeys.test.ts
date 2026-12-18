import { describe, expect, it } from "vitest";
import { moveOnShelf, rovingStop, stopOnNextLine } from "./shelfKeys";

describe("moveOnShelf (30 volumes, 12 per row)", () => {
  const move = (index: number, key: string) => moveOnShelf(index, key, 12, 30);
  it("moves one volume with the side arrows", () => {
    expect(move(5, "ArrowRight")).toBe(6);
    expect(move(5, "ArrowLeft")).toBe(4);
  });
  it("stops at the ends", () => {
    expect(move(29, "ArrowRight")).toBe(29);
    expect(move(0, "ArrowLeft")).toBe(0);
  });
  it("moves a row with up and down", () => {
    expect(move(0, "ArrowDown")).toBe(12);
    expect(move(15, "ArrowUp")).toBe(3);
  });
  it("clamps to the last volume and the first", () => {
    expect(move(25, "ArrowDown")).toBe(29);
    expect(move(29, "ArrowDown")).toBe(29);
    expect(move(3, "ArrowUp")).toBe(0);
  });
  it("jumps with Home and End", () => {
    expect(move(10, "Home")).toBe(0);
    expect(move(10, "End")).toBe(29);
  });
  it("ignores other keys", () => {
    expect(move(10, "x")).toBeNull();
    expect(move(10, "Enter")).toBeNull();
  });
});

describe("rovingStop", () => {
  const stops = ["a", "b", "c", "add"];
  it("is the first stop when none is remembered", () => {
    expect(rovingStop(stops, null)).toBe("a");
  });
  it("keeps the remembered book when polling inserts or reorders books before it", () => {
    expect(rovingStop(["new", "a", "b", "c", "add"], "b")).toBe("b");
    expect(rovingStop(["c", "b", "a", "add"], "b")).toBe("b");
  });
  it("keeps the Add a book slot", () => {
    expect(rovingStop(stops, "add")).toBe("add");
  });
  it("falls back to the first stop when the remembered book is gone", () => {
    expect(rovingStop(["a", "c", "add"], "b")).toBe("a");
  });
  it("is null on an empty shelf", () => {
    expect(rovingStop([], "b")).toBeNull();
  });
});

describe("stopOnNextLine (ArrowUp / ArrowDown keep their column)", () => {
  // A shelf of 12, 12 and 7 stops (the last line: 6 volumes and Add a book), 80 px wide with 10 px gaps; every stop is
  // 270 px tall and the lines sit 336 px apart. The boxes are offsetTop / offsetLeft / offsetWidth / offsetHeight.
  const line = (row: number, n: number, width = 80) =>
    Array.from({ length: n }, (_, j) => ({ top: 30 + row * 336, left: 22 + j * (width + 10), width, height: 270 }));
  const SHELF = [...line(0, 12), ...line(1, 12), ...line(2, 7)];

  it("down from the second line, right side: the stop nearest below (not index + 12, past the end)", () => {
    // index 20 is line 2, column 8; the last line has columns 0..6, so column 6 (index 30) is nearest
    expect(stopOnNextLine(SHELF, 20, "down")).toBe(30);
    expect(stopOnNextLine(SHELF, 23, "down")).toBe(30);
  });

  it("up from the short last line keeps the column", () => {
    expect(stopOnNextLine(SHELF, 30, "up")).toBe(18); // column 6 of line 2
    expect(stopOnNextLine(SHELF, 24, "up")).toBe(12); // column 0
  });

  it("between full lines it is the same column", () => {
    expect(stopOnNextLine(SHELF, 5, "down")).toBe(17);
    expect(stopOnNextLine(SHELF, 17, "up")).toBe(5);
  });

  it("at the top or bottom line it stays", () => {
    expect(stopOnNextLine(SHELF, 3, "up")).toBe(3);
    expect(stopOnNextLine(SHELF, 27, "down")).toBe(27);
  });

  it("spines of different widths: the nearest centre wins, and a stop's own height does not split a line", () => {
    const boxes = [
      { top: 0, left: 0, width: 150, height: 270 }, // centre 75
      { top: 0, left: 160, width: 50, height: 270 }, // centre 185
      { top: 336, left: 0, width: 60, height: 270 }, // centre 30
      { top: 356, left: 70, width: 90, height: 250 }, // shorter, same bottom: centre 115, same line
    ];
    expect(stopOnNextLine(boxes, 1, "down")).toBe(3);
    expect(stopOnNextLine(boxes, 0, "down")).toBe(3); // 75: 45 from 30, 40 from 115
    expect(stopOnNextLine(boxes, 2, "up")).toBe(0);
    expect(stopOnNextLine(boxes, 3, "up")).toBe(0); // 115: 40 from 75, 70 from 185
  });

  it("an empty list or a bad index stays put", () => {
    expect(stopOnNextLine([], 0, "down")).toBe(0);
    expect(stopOnNextLine(SHELF, 99, "up")).toBe(99);
  });
});
