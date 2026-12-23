import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { MeUser } from "@/lib/api";
import type { MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { AccountPanel, SignOutRow } from "@/components/settings/AccountPanel";
import { DeleteAccountDialog, DeleteAccountField } from "./DeleteAccountDialog";

// Signing out and deleting the account: the person's own key goes out of this browser first, and nothing about it holds either of them up.
const did = vi.hoisted(() => ({ list: [] as string[], forget: async (): Promise<void> => undefined, server: async (): Promise<void> => undefined }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/forgetKey", () => ({ forgetKeys: () => (did.list.push("key"), did.forget()) }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  signOut: () => (did.list.push("sign out"), did.server()),
  deleteAccount: () => (did.list.push("delete"), did.server()),
}));
vi.mock("./deletedNotice", () => ({ landAfterDelete: () => did.list.push("land") }));

const USER = { id: "u1", role: "member", name: "Sample", handle: "sample", email: "reader@example.test", default_visibility: "public", welcomed: true, handle_can_change_on: null } as MeUser;
const ME: MeState = { status: "ready", user: USER, signup: "open", google: true, canMake: true, making: "open", canDelete: true, refresh: async () => {} };

const signOutNow = async () => {
  const panel = stage(AccountPanel, { me: ME }).tree() as ReactElement<object>;
  const s = stage(panel.type as (props: object) => ReactElement, panel.props);
  s.props(SignOutRow)!.onSignOut();
  await s.settle();
  return s;
};
const deleteNow = async (typed = "sample") => {
  const s = stage(DeleteAccountDialog, { handle: "sample", refresh: async () => {}, onClose: () => undefined });
  s.props(DeleteAccountField)!.onChange(typed);
  s.draw();
  (s.all("form")[0].props.onSubmit as () => void)();
  await s.settle();
  return s;
};

beforeEach(() => {
  Object.assign(did, { list: [], forget: async () => undefined, server: async () => undefined });
  const page = emptyPage();
  vi.stubGlobal("window", { ...page.window, location: { ...page.window, reload: () => did.list.push("reload") } });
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
