import { describe, expect, it } from "vitest";
import { moveOnShelf } from "./shelfKeys";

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
