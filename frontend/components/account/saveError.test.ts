import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { isUnauthorized, saveError } from "./saveError";

describe("isUnauthorized (a 401 on a save: the person is signed out, the screen asks who is signed in again)", () => {
  it("is true for a 401 only", () => {
    expect(isUnauthorized(new ApiError("The server answered 401", 401))).toBe(true);
    for (const e of [new ApiError("x", 403), new ApiError("x", 422), new ApiError("x", 500), new ApiError("x", 0), new Error("401"), 401, null]) expect(isUnauthorized(e)).toBe(false);
  });
});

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
