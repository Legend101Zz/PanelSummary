import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { READ_LIMIT_MS, WRITE_LIMIT_MS } from "@/lib/api";
import { addressed, elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { Button } from "@/components/ui";
import { Modal } from "@/components/account/Modal";
import { SendLink, ShareMenu } from "./ShareMenu";

// The menu can't be closed while a link is being turned off. A server that never answers must not lock anybody in: here with the real requests and their time limits.
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/me", async (original) => ({ ...(await original<typeof import("@/lib/me")>()), useMe: () => ({ status: "ready", user: { id: "me", role: "member" }, refresh: async () => undefined }) }));

const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
/** Whether the server answers. */
let answers = true;
beforeEach(() => {
  answers = true;
  vi.useFakeTimers();
  const site = addressed("/books/b1");
  vi.stubGlobal("window", emptyPage({ window: site }).window);
  vi.stubGlobal("document", emptyPage().document);
  vi.stubGlobal("fetch", (url: string, { signal }: RequestInit) =>
    answers
      ? Promise.resolve(new Response(JSON.stringify(url.endsWith("/links/me") ? { book_id: "b1", card: "c" } : { id: "b1", mine: true, visibility: "private", link: LINK })))
      : new Promise((_, no) => signal!.addEventListener("abort", () => no(new Error("aborted")))),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("the server never answers: the time limit of a press and the one of a look, and then the menu says that nobody can tell, and can be closed", async () => {
  const closed = vi.fn();
  const s = stage(ShareMenu, { book: { id: "b1", title: "Four Tales", author: "", owner_handle: "writer", visibility: "private" as const, mine: true }, onClose: closed });
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    s.draw();
  };
  const press = (what: string) => {
    const el = elementsWith(s.tree(), "data-share").find((e) => e.type === Button && e.props["data-share"] === what)!;
    (el.props.onClick as () => void)();
    s.draw();
  };
  await wait(10);
  await wait(10);
  expect((s.props(SendLink) as unknown as { url: string }).url).toContain(`/s/${LINK}`);
  answers = false;
  press("off");
  press("yes");
  await wait(WRITE_LIMIT_MS + READ_LIMIT_MS - 100);
  expect(s.props(Modal)!.busy).toBe(true);
  await wait(200);
  expect([s.props(Modal)!.busy, elementsWith(s.tree(), "role").filter((e) => e.props.role === "alert").map((e) => e.props.children)]).toEqual([false, ["We could not tell if this worked."]]);
  s.props(Modal)!.onClose();
  expect(closed).toHaveBeenCalledTimes(1);
});
