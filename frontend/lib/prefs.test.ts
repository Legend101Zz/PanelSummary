import { describe, expect, it } from "vitest";
import { READER_MODE_PREF, resolveReaderMode } from "./prefs";

describe("resolveReaderMode", () => {
  it("keeps the saved mode on any width", () => {
    expect(resolveReaderMode("page", 390)).toBe("page");
    expect(resolveReaderMode("panel", 1440)).toBe("panel");
  });
  it("opens panel by panel on a narrow screen and a whole page on a wide one when nothing is saved", () => {
    expect(resolveReaderMode(null, 699)).toBe("panel");
    expect(resolveReaderMode(null, 700)).toBe("page");
  });
  it("ignores a saved value it does not know", () => {
    expect(resolveReaderMode("sideways", 1440)).toBe("page");
    expect(resolveReaderMode("", 390)).toBe("panel");
  });
  it("is stored under the key the reader has always used", () => {
    expect(READER_MODE_PREF).toBe("reader-mode");
  });
});
