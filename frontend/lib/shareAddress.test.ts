import { describe, expect, it } from "vitest";
import { isBookId, isLink, pageAsked, sharedHref, underLink } from "./shareAddress";

const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";

describe("the address of a shared page", () => {
  it("page 1 is the manga itself", () => {
    expect([sharedHref("b1", 1), sharedHref("b1", 3)]).toEqual(["/m/b1", "/m/b1/3"]);
  });
  it.each(["99999", "0", "abc", "-1", "1e3", "007", "1.5", "+2", " 2", "2 ", "٣", "0x2", "", "2/", "Infinity", "2\n"])("a page that is no page (%j) is page 1", (piece) => {
    expect(pageAsked(piece)).toBe(1);
  });
  it("a page is what it says, and none is page 1", () => {
    expect([pageAsked("1"), pageAsked("3"), pageAsked("99"), pageAsked("1200"), pageAsked(undefined)]).toEqual([1, 3, 99, 1200, 1]);
  });
});

describe("what can be a book, and what can be a link", () => {
  it("a book is 24 small hex digits", () => {
    expect(isBookId("0123456789abcdef01234567")).toBe(true);
    for (const no of ["", "0123456789ABCDEF01234567", "0123456789abcdef0123456", "0123456789abcdef012345678", "0123456789abcdef0123456g", "0123456789abcdef01234567\n", "..%2Fjobs"]) expect(isBookId(no), no).toBe(false);
  });
  it("a link is 43 letters of the server's kind", () => {
    expect(isLink(LINK)).toBe(true);
    for (const no of ["", LINK.slice(1), `${LINK}a`, `${LINK}\n`, LINK.replace("-", "."), LINK.replace("-", "é"), LINK.replace("-", " ")]) expect(isLink(no), no).toBe(false);
  });
});

describe("the pages that a secret link opens", () => {
  it("are all the ones under /s, also written in another way", () => {
    for (const path of ["/s", "/s/", `/s/${LINK}`, `/s/${LINK}/`, `/s/${LINK}/x`, `/%73/${LINK}`, `/s%2F${LINK}`, `/s/%E0%A4%A`]) expect(underLink(path), path).toBe(true);
  });
  it("and no others", () => {
    for (const path of ["/", "/shelf", "/settings", "/m/s", "/m/b1", "/books/s", "/S/x", "/%"]) expect(underLink(path), path).toBe(false);
  });
});
