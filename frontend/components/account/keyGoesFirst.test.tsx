import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { Notice } from "@/components/ui";
import type { MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { AccountPanel, SignOutRow } from "@/components/settings/AccountPanel";
import { DeleteAccountDialog, DeleteAccountField } from "./DeleteAccountDialog";
import { KeyStayedNotice } from "./KeyStayedNotice";

// Signing out and deleting the account: the person's own key goes out of this browser first, and nothing about it holds either of them up.
const did = vi.hoisted(() => ({ list: [] as string[], forget: async (): Promise<void> => undefined, look: async (_: string): Promise<boolean> => false, server: async (): Promise<void> => undefined, at: null as unknown }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/forgetKey", () => ({ forgetKeys: () => (did.list.push("key"), did.forget()) }));
vi.mock("@/lib/ownKey/keyStore", () => ({ keyState: async (person: string) => ({ saved: await did.look(person), tested_at: null }) }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  signOut: () => (did.list.push("sign out"), did.server()),
  deleteAccount: () => (did.list.push("delete"), did.server()),
}));
vi.mock("./deletedNotice", () => ({ landAfterDelete: () => did.list.push("land") }));

const USER = { id: "u1", role: "member", name: "Sample", handle: "sample", email: "reader@example.test", default_visibility: "public", welcomed: true, handle_can_change_on: null } as MeUser;
const ME: MeState = { status: "ready", user: USER, signup: "open", google: true, canMake: true, making: "open", canDelete: true, refresh: async () => {} };

const signOutNow = async (me = ME) => {
  const panel = stage(AccountPanel, { me }).tree() as ReactElement<object>;
  const s = stage(panel.type as (props: object) => ReactElement, panel.props, [[MeContext, me]]);
  s.props(SignOutRow)!.onSignOut();
  await s.settle();
  return s;
};
const deleteNow = async (typed = "sample", me = ME) => {
  const s = stage(DeleteAccountDialog, { handle: "sample", refresh: async () => {}, onClose: () => undefined }, [[MeContext, me]]);
  s.props(DeleteAccountField)!.onChange(typed);
  s.draw();
  (s.all("form")[0].props.onSubmit as () => void)();
  await s.settle();
  return s;
};

/** sessionStorage of this tab: it is still there after the reload. */
const tab = new Map<string, string>();
beforeEach(() => {
  tab.clear();
  Object.assign(did, { list: [], forget: async () => undefined, look: async () => false, server: async () => undefined, at: null });
  const page = emptyPage();
  const sessionStorage = { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => void tab.set(k, v), removeItem: (k: string) => void tab.delete(k) };
  // a person far down on Settings, in the chapter that the address names
  const history = { state: { next: "its own" }, scrollRestoration: "auto", replaceState: (state: unknown, _: string, url: string) => void (did.at = [state, url]) };
  const location = { pathname: "/settings", search: "", hash: "#account", reload: () => did.list.push("reload") };
  vi.stubGlobal("window", { ...page.window, sessionStorage, history, location });
  vi.stubGlobal("document", page.document);
  return () => vi.unstubAllGlobals();
});

describe("the key goes before the session does", () => {
  it("signing out", async () => {
    await signOutNow();
    expect(did.list).toEqual(["key", "sign out", "reload"]);
  });
  it("deleting the account", async () => {
    await deleteNow();
    expect(did.list).toEqual(["key", "delete", "land"]);
  });
  it("the server is asked only when the key is gone, or when it is known that it does not go", async () => {
    let go!: () => void;
    did.forget = () => new Promise((r) => (go = r));
    const s = await signOutNow();
    expect(did.list).toEqual(["key"]);
    go();
    await s.settle();
    expect(did.list).toEqual(["key", "sign out", "reload"]);
  });
  it("both go on when the key can't be removed", async () => {
    did.forget = async () => Promise.reject(new Error("This browser can't keep a key."));
    await signOutNow();
    await deleteNow();
    expect(did.list).toEqual(["key", "sign out", "reload", "key", "delete", "land"]);
  });
  it("a deletion that is not confirmed takes nothing away", async () => {
    await deleteNow("other");
    expect(did.list).toEqual([]);
  });
});

describe("a key that could not be removed is spoken of on the page that comes after", () => {
  const no = async (): Promise<never> => Promise.reject(new Error("This browser can't keep a key."));
  const after = async () => {
    const s = stage(KeyStayedNotice, {});
    await s.settle();
    return s;
  };
  const words = (el: unknown): string => (typeof el === "string" ? el : Array.isArray(el) ? el.map(words).join("") : (el as ReactElement<{ children?: unknown }> | null)?.props ? words((el as ReactElement<{ children?: unknown }>).props.children) : "");

  it.each([["signing out", signOutNow, "sign out"], ["deleting the account", () => deleteNow(), "delete"]])("%s: once, and with nothing of the key or the person in what is kept for it", async (_, leave, name) => {
    Object.assign(did, { forget: no, look: async (person: string) => person === "u1" });
    await leave();
    expect(did.list.slice(0, 2)).toEqual(["key", name]);
    expect([...tab]).toEqual([["ps-key-stayed", "1"]]);
    const s = await after();
    const notice = s.all(Notice)[0];
    expect(notice.props).toMatchObject({ tone: "needs", role: "alert", title: "If you saved a key in this browser, it could not be removed." });
    expect(words(notice)).toBe("To be sure, delete the key at MiniMax.");
    expect(tab.size).toBe(0);
    expect((await after()).all(Notice)).toEqual([]);
  });
  it("and it is on the screen: that page does not go to the chapter in the address, nor back to where the person was, while the notice is open", async () => {
    Object.assign(did, { forget: no, look: async () => true });
    await signOutNow();
    expect(did.at).toEqual([{ next: "its own" }, "/settings"]);
    const box = { focus: () => did.list.push("focus"), scrollIntoView: () => did.list.push(`into view, ${window.history.scrollRestoration}`) };
    did.list = [];
    const s = stage(KeyStayedNotice, {}, [], () => box);
    await s.settle();
    expect(did.list).toEqual(["focus", "into view, manual"]);
    s.leave();
    expect(window.history.scrollRestoration).toBe("auto");
  });
  it("without such a key the page opens where it was", async () => {
    await signOutNow();
    await after();
    expect([did.at, window.history.scrollRestoration]).toEqual([null, "auto"]);
  });
  it("it stays until it is closed", async () => {
    tab.set("ps-key-stayed", "1");
    const s = await after();
    const close = s.all((await import("@/components/ui")).IconButton)[0];
    (close.props.onClick as () => void)();
    s.draw();
    expect(s.all(Notice)).toEqual([]);
  });
  it("not when the key is gone after all, or there was none", async () => {
    did.forget = no;
    await signOutNow();
    expect(tab.size).toBe(0);
    expect((await after()).all(Notice)).toEqual([]);
  });
  it("a browser that does not say: only to a person who could have saved one", async () => {
    Object.assign(did, { forget: no, look: no });
    await signOutNow();
    expect(tab.size).toBe(0);
    await signOutNow({ ...ME, ownKey: true });
    expect(tab.size).toBe(1);
  });
  it("not when the sign-out fails: the person is still here, and so is the button in Settings", async () => {
    Object.assign(did, { forget: no, look: async () => true, server: no });
    await signOutNow();
    expect(did.list).toEqual(["key", "sign out"]);
    expect(tab.size).toBe(0);
  });
  it("a tab whose storage is blocked: signing out goes on", async () => {
    Object.assign(did, { forget: no, look: async () => true });
    Object.defineProperty(window, "sessionStorage", { get: () => { throw new Error("blocked"); } });
    await signOutNow();
    expect(did.list).toEqual(["key", "sign out", "reload"]);
    expect((await after()).all(Notice)).toEqual([]);
  });
});
