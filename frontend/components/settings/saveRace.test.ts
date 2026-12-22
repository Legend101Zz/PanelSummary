import { describe, expect, it } from "vitest";
import { afterSave } from "./saveRace";

describe("afterSave: what a save's answer may do to the field", () => {
  it("adopts the answer and says Saved. when the field still holds what was sent", () => {
    expect(afterSave(true, false)).toEqual({ adopt: true, saved: true, again: false });
    expect(afterSave(true, true)).toEqual({ adopt: true, saved: true, again: false });
  });
  it("leaves newer typing alone, says nothing is saved, and asks for another save when the field now differs from the server", () => {
    expect(afterSave(false, true)).toEqual({ adopt: false, saved: false, again: true });
  });
  it("needs no other save when the person typed their way back to what the server has", () => {
    expect(afterSave(false, false)).toEqual({ adopt: false, saved: false, again: false });
  });
});
