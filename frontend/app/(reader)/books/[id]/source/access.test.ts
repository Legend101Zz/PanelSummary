import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { sourceAccess } from "./access";

describe("sourceAccess: who gets the PDF viewer, and who the 404 screen", () => {
  it("the book says it: yes for the maker and for the sample, no for anyone else", () => {
    expect(sourceAccess({ can_see_source: true }, null)).toBe("yes");
    expect(sourceAccess({ can_see_source: false }, null)).toBe("no");
  });
  it("a book that is not there, or a private one that is not theirs (404), is a no", () => {
    expect(sourceAccess(null, new ApiError("Not found", 404))).toBe("no");
  });
  it("any other failure leaves it to the viewer, whose own PDF request is refused for a person who may not", () => {
    expect(sourceAccess(null, new ApiError("Can't reach PanelSummary. Try again in a minute.", 0))).toBe("yes");
    expect(sourceAccess(null, new ApiError("The server answered 500", 500))).toBe("yes");
  });
});
