import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookDetail, EditionDetail, MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import BookPage from "@/app/(app)/books/[id]/page";
import { Reader } from "@/components/reader/Reader";
import type { FreeView } from "./FreePages";

// Own keys can be built and still be switched off on the site (OWN_KEY): no page may offer one then.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "b1" }), useRouter: () => ({ push: () => undefined }), useSearchParams: () => new URLSearchParams("edition=e1&page=2") }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => server.book,
  listEditions: async () => [server.edition],
  getEdition: async () => server.edition,
  getBookParts: async () => null,
  getStatus: async () => null,
  getMe: async () => ({ free: null }),
  loadPage: async () => ({ status: "pending" }),
}));

const EDITION = { id: "e1", book_id: "b1", status: "cancelled", lane: "free", page_total: 4, provider_stop: null, go_on: { can_start: true }, pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "pending" }] } as unknown as EditionDetail;
const me = (ownKey: boolean | undefined): [object, unknown][] => [
  [MeContext, { status: "ready", user: { id: "u1", role: "member" } as MeUser, signup: "open", google: true, canMake: true, making: "open", canDelete: false, ownKey, refresh: async () => {} } satisfies MeState],
];

beforeEach(() => {
  Object.assign(server, { book: { id: "b1", title: "Two Tales", status: "parsed", sections: [], mine: true, can_edit: true, can_make: true } as unknown as BookDetail, edition: EDITION });
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  return () => vi.unstubAllGlobals();
});

/** Every set of facts about the free pages that a page hands to its parts. */
const views = (tree: unknown) => elementsWith(tree, "free").map((e) => e.props.free as FreeView | null).filter((v): v is FreeView => typeof v === "object" && v !== null);

describe("an own key is offered only when the server says that this person may use one", () => {
  it.each([[true, true], [false, false], [undefined, false]])("own_key %s: offered %s, on the book page and in the reader", async (said, offered) => {
    for (const s of [stage(BookPage, {}, me(said) as never), stage(Reader, { bookId: "b1" }, me(said) as never)]) {
      await s.settle();
      const given = views(s.tree());
      expect(given.length).toBeGreaterThan(0);
      for (const v of given) expect(v.ownKey).toBe(offered);
    }
  });

  it("the switch in the code is read in one place, together with the server's word", () => {
    const root = resolve(__dirname, "../..");
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (["node_modules", ".next"].includes(e.name) ? [] : files(join(dir, e.name))) : /(?<!\.test)\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    expect(files(root).filter((f) => /FEATURES\s*\.\s*ownKey/.test(readFileSync(f, "utf8"))).map((f) => relative(root, f))).toEqual(["lib/me.tsx"]);
  });
});
