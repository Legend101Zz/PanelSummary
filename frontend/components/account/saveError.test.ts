import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { saveError } from "./saveError";

describe("saveError", () => {
  it("says the server's sentence for a refused value (422)", () => {
    expect(saveError(new ApiError("This handle is taken.", 422))).toBe("This handle is taken.");
  });
  it("says one plain sentence for anything else", () => {
    for (const e of [new ApiError("The server answered 500", 500), new ApiError("Can't reach the PanelSummary server.", 0), new ApiError("The server answered 422", 422), new Error("x"), "nope"]) {
      expect(saveError(e)).toBe(ACCOUNT.saveFailed);
    }
  });
});
