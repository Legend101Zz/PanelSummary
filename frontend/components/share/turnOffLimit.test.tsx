import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { READ_LIMIT_MS, WRITE_LIMIT_MS, type BookDetail } from "@/lib/api";
import { addressed, elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { Button } from "@/components/ui";
import { Modal } from "@/components/account/Modal";
import { SendLink, ShareMenu } from "./ShareMenu";
import { OFF_WAIT_MS } from "./useSecretLink";

// The menu can't be closed while a link is being turned off. A server that never answers must not lock anybody in: here with the real requests and their time limits.
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/me", async (original) => ({ ...(await original<typeof import("@/lib/me")>()), useMe: () => ({ status: "ready", user: { id: "me", role: "member" }, refresh: async () => undefined }) }));

const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
/** What the server has, and whether it answers: a look, and a press. */
let link: string | null = LINK;
let answers = { look: true, press: true };
let asked: string[] = [];
/** The press that waits is answered now: with what the server has, or it is refused. */
let answerPress = (_refused?: "refused") => {};
beforeEach(() => {
  link = LINK;
  answers = { look: true, press: true };
  asked = [];
  vi.useFakeTimers();
  const site = addressed("/books/b1");
  vi.stubGlobal("window", emptyPage({ window: site }).window);
  vi.stubGlobal("document", emptyPage().document);
  vi.stubGlobal("fetch", (url: string, { signal, method }: RequestInit) => {
    const what = method ? "press" : "look";
    asked.push(what);
    const say = () => new Response(JSON.stringify(url.endsWith("/links/me") ? { book_id: "b1", card: "c" } : what === "press" ? { link, card: null } : { id: "b1", mine: true, visibility: "private", link }));
    if (answers[what]) return Promise.resolve(say());
    return new Promise((yes, no) => {
      signal!.addEventListener("abort", () => no(new Error("aborted")));
      if (what === "press") answerPress = (refused) => yes(refused ? new Response("{}", { status: 503 }) : say());
    });
  });
});
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(WRITE_LIMIT_MS + READ_LIMIT_MS); // no press goes on into the next test
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function turnedOff(server: { look: boolean }) {
  const closed = vi.fn();
  const changed = vi.fn();
  const s = stage(ShareMenu, { book: { id: "b1", title: "Four Tales", author: "", owner_handle: "writer", visibility: "private" as const, mine: true } satisfies Partial<BookDetail>, part: null, onClose: closed, onChange: changed });
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    s.draw();
  };
  const button = (what: string) => elementsWith(s.tree(), "data-share").find((e) => e.type === Button && e.props["data-share"] === what && !held(e));
  const held = (e: unknown) => elementsWith(s.tree(), "data-reserve").some((r) => elementsWith([r.props.children], "data-share").some((x) => x === e));
  const press = (what: string) => {
    (button(what)!.props.onClick as () => void)();
    s.draw();
  };
  await wait(10);
  await wait(10);
  expect((s.props(SendLink) as unknown as { url: string }).url).toContain(`/s/${LINK}`);
  answers = { ...server, press: false };
  asked = [];
  press("off");
  press("yes");
  return {
    closed,
    changed,
    wait,
    press,
    busy: () => s.props(Modal)!.busy,
    close: () => s.props(Modal)!.onClose(),
    alert: () => elementsWith(s.tree(), "role").filter((e) => e.props.role === "alert").map((e) => e.props.children),
    problem: () => elementsWith(s.tree(), "problem").map((e) => e.props.problem).filter(Boolean),
    /** Whether a link is offered. */
    offered: () => (s.all(SendLink) as unknown as { props: { url: string } }[]).some((e) => !e.props.url.endsWith("/s/")),
    makes: () => !!button("make"),
  };
}
const NOT_YET = ["We can't tell yet if the link is off."];

it("the server never answers: after 10 seconds nobody is kept in the menu, it says that nobody can tell yet, and in the end that nobody could", async () => {
  const m = await turnedOff({ look: false });
  await m.wait(OFF_WAIT_MS - 100);
  expect([m.busy(), m.alert()]).toEqual([true, []]);
  await m.wait(200);
  expect([m.busy(), m.alert(), m.offered(), asked]).toEqual([false, NOT_YET, false, ["press", "look"]]);
  await m.wait(READ_LIMIT_MS);
  expect([m.busy(), m.alert(), m.offered()]).toEqual([false, ["We could not tell if this worked."], false]);
  m.close();
  expect([m.closed.mock.calls.length, m.changed.mock.calls.length]).toEqual([1, 1]); // the page behind asks for itself
});

it("only the answer is late: what is true is asked for after 10 seconds, and shown", async () => {
  const m = await turnedOff({ look: true });
  link = null;
  await m.wait(OFF_WAIT_MS + 100);
  await m.wait(10);
  expect([m.busy(), m.alert(), m.offered(), m.makes(), asked]).toEqual([false, [], false, true, ["press", "look"]]);
});

it("the link is still on after 10 seconds and the press can still come true: it is not shown as a good one before that is over", async () => {
  const m = await turnedOff({ look: true });
  await m.wait(OFF_WAIT_MS + 100);
  await m.wait(5_000);
  expect([m.busy(), m.alert(), m.offered()]).toEqual([false, NOT_YET, false]);
  link = null;
  answerPress();
  await m.wait(10);
  await m.wait(10);
  expect([m.alert(), m.offered(), m.makes()]).toEqual([[], false, true]);
});

it("the press never comes true: the link is there again, and the menu says that it is still on", async () => {
  const m = await turnedOff({ look: true });
  await m.wait(WRITE_LIMIT_MS - 100);
  expect([m.alert(), m.offered()]).toEqual([NOT_YET, false]);
  await m.wait(200);
  await m.wait(10);
  expect([m.busy(), m.offered(), m.makes(), m.problem()]).toEqual([false, true, false, ["The link is still on. Try again."]]);
});

it("a look hangs after a press that was refused: that is 10 seconds in all, too", async () => {
  const m = await turnedOff({ look: false });
  await m.wait(4_000);
  answerPress("refused");
  await m.wait(OFF_WAIT_MS - 4_000 - 100);
  expect(m.busy()).toBe(true);
  await m.wait(200);
  expect([m.busy(), m.alert()]).toEqual([false, NOT_YET]);
});
