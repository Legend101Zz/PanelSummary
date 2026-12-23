import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./Reader.tsx", import.meta.url), "utf8");

// Next patches replaceState and keeps its own state only when it is handed one that is not its own. A copy of
// history.state is its own, so the router never hears the new address and Back then goes wrong.
describe("the reader's address", () => {
  it("changes with a null state", () => {
    const calls = [...source.matchAll(/history\.replaceState\(([^,]*),/g)].map((m) => m[1].trim());
    expect(calls).toEqual(["null"]);
  });
});
