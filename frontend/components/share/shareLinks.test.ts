import { describe, expect, it } from "vitest";
import { shareTargets } from "./shareLinks";

const BOOK = "0123456789abcdef01234567";
const URL_ = `https://site.test/m/${BOOK}/3?part=76543210fedcba9876543210`;
const read = (address: string) => {
  const { origin, protocol, pathname, searchParams } = new URL(address);
  return { at: protocol === "mailto:" ? protocol : origin + pathname, ...Object.fromEntries(searchParams) };
};

describe("where a link can be sent", () => {
  it("is the address of each with the title and the link in it", () => {
    const to = shareTargets(URL_, "Four Tales, page 3");
    expect(read(to.whatsapp)).toEqual({ at: "https://wa.me/", text: `Four Tales, page 3\n${URL_}` });
    expect(read(to.x)).toEqual({ at: "https://x.com/intent/post", text: "Four Tales, page 3", url: URL_ });
    expect(read(to.telegram)).toEqual({ at: "https://t.me/share/url", url: URL_, text: "Four Tales, page 3" });
    expect(read(to.email)).toEqual({ at: "mailto:", subject: "Four Tales, page 3", body: URL_ });
  });

  // the title was written by a stranger, or comes out of a PDF
  it.each(["Fish & Chips = 50% #1?", `"><script>alert(1)</script>`, "a&url=https://evil.test&text=b", "狐の話 🦊", "+ and %20", "ألف ليلة وليلة (1001 Nights)", "\u202Eבראשית\u202C, part 2"])("a title stays a title: %s", (title) => {
    const to = shareTargets(URL_, title);
    expect(read(to.whatsapp)).toEqual({ at: "https://wa.me/", text: `${title}\n${URL_}` });
    expect(read(to.x)).toEqual({ at: "https://x.com/intent/post", text: title, url: URL_ });
    expect(read(to.telegram)).toEqual({ at: "https://t.me/share/url", url: URL_, text: title });
    expect(read(to.email)).toEqual({ at: "mailto:", subject: title, body: URL_ });
    for (const address of Object.values(to)) expect(address).toMatch(/^[\x21-\x7e]+$/);
  });

  it("without a title it is the link alone", () => {
    const to = shareTargets(URL_, null);
    expect([read(to.whatsapp), read(to.x), read(to.telegram), read(to.email)]).toEqual([{ at: "https://wa.me/", text: URL_ }, { at: "https://x.com/intent/post", url: URL_ }, { at: "https://t.me/share/url", url: URL_ }, { at: "mailto:", body: URL_ }]);
  });

  it("a title is one line, so that it can't write a second line into the head of a mail", () => {
    expect(read(shareTargets(URL_, " Two\r\nBcc: all@example.test\t lines ").email)).toEqual({ at: "mailto:", subject: "Two Bcc: all@example.test lines", body: URL_ });
  });
});
