import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL } from "./api";
import { shareTags } from "./shareTags";

const B = "0123456789abcdef01234567";
const BOOK = { id: B, title: "Four Tales", author: "Andersen", maker: "writer" };
const SITE = "https://site.example.test";

afterEach(() => vi.unstubAllEnvs());

describe("the preview of a shared page", () => {
  it("names the manga, its maker and its picture, in full addresses", () => {
    const tags = shareTags("manga", BOOK, 1, SITE);
    const picture = { url: `${API_URL}/cards/m/${B}.png`, width: 1200, height: 630, type: "image/png", alt: "Four Tales" };
    const says = { title: "Four Tales", description: "Read it as a manga. Book by Andersen · made by @writer" };
    expect(tags).toEqual({
      title: { absolute: "Four Tales | PanelSummary" },
      description: says.description,
      openGraph: { ...says, type: "website", siteName: "PanelSummary", url: `${SITE}/m/${B}`, images: [picture] },
      twitter: { ...says, card: "summary_large_image", images: [picture] },
    });
  });

  it("of one page: its number, its own picture and its own address", () => {
    const tags = shareTags("manga", BOOK, 3, SITE);
    expect(tags).toMatchObject({ title: { absolute: "Four Tales, page 3 | PanelSummary" }, openGraph: { title: "Four Tales, page 3", url: `${SITE}/m/${B}/3`, images: [{ url: `${API_URL}/cards/m/${B}/3.png`, alt: "Four Tales, page 3" }] } });
    expect(tags.robots).toBeUndefined();
  });

  it("of a secret link: the picture by its card, no address of the page, and no robot keeps it", () => {
    const tags = shareTags("link", { ...BOOK, card: "c4rd" }, 1, SITE);
    expect(tags).toMatchObject({ robots: { index: false }, openGraph: { title: "Four Tales", images: [{ url: `${API_URL}/cards/s/c4rd.png` }] } });
    expect((tags.openGraph as { url?: string }).url).toBeUndefined();
    // what a chat company gets to see would tell which public address the book has once it is public
    expect(JSON.stringify(tags)).not.toContain(B);
  });

  it("of the part that the link names: in the address and in the picture's", () => {
    const part = "76543210fedcba9876543210";
    for (const page of [1, 3]) {
      const end = page > 1 ? `/${page}` : "";
      const picture = { url: `${API_URL}/cards/m/${B}${end}.png?part=${part}` };
      expect(shareTags("manga", BOOK, page, SITE, part)).toMatchObject({ openGraph: { url: `${SITE}/m/${B}${end}?part=${part}`, images: [picture] }, twitter: { images: [picture] } });
    }
    const tags = shareTags("link", { ...BOOK, card: "c4rd" }, 1, SITE, part);
    expect(tags).toMatchObject({ openGraph: { images: [{ url: `${API_URL}/cards/s/c4rd.png?part=${part}` }] } });
    expect((tags.openGraph as { url?: string }).url).toBeUndefined();
    for (const kind of ["manga", "link"] as const) expect(shareTags(kind, null, 1, SITE, part)).toEqual({ robots: { index: false } });
  });

  it("where the API is a path of the site, as on the live one, the picture has the site's address in front", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "/api");
    vi.resetModules();
    const tags = (await import("./shareTags")).shareTags("manga", BOOK, 3, SITE);
    expect(tags).toMatchObject({ openGraph: { images: [{ url: `${SITE}/api/cards/m/${B}/3.png` }] }, twitter: { images: [{ url: `${SITE}/api/cards/m/${B}/3.png` }] } });
  });

  it("of a manga that is not there: the site's plain tags, and no robot keeps the page", () => {
    for (const kind of ["manga", "link"] as const) for (const page of [1, 3]) expect(shareTags(kind, null, page, SITE)).toEqual({ robots: { index: false } });
    expect(shareTags("link", BOOK, 1, SITE)).toEqual({ robots: { index: false } }); // a link without a card is none
  });

  it("of a site that does not know its own address: the site's plain tags. A public manga may still be found", () => {
    expect(shareTags("manga", BOOK, 1, null)).toEqual({});
    expect(shareTags("link", { ...BOOK, card: "c4rd" }, 1, null)).toEqual({ robots: { index: false } });
  });

  it("a strange title stays as it is, whole", () => {
    for (const title of ["</title><script>alert(1)</script>", "Fish & Chips \"to go\"", "$& %s $1", "🦊 狐の話", "x".repeat(300)]) {
      const tags = shareTags("manga", { ...BOOK, title }, 1, SITE);
      expect(tags).toMatchObject({ title: { absolute: `${title} | PanelSummary` }, openGraph: { title }, twitter: { title } });
    }
  });

  it("a book without an author or a maker says what it can", () => {
    expect(shareTags("manga", { ...BOOK, author: null }, 1, SITE).description).toBe("Read it as a manga. Made by @writer");
    expect(shareTags("manga", { ...BOOK, author: null, maker: null }, 1, SITE).description).toBe("Read it as a manga.");
  });
});
