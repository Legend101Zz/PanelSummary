import { describe, expect, it, vi } from "vitest";
import { ApiError, type BookDetail, type LibraryBook, type Me, type MeUser } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { NotSaved, isUnauthorized, saveError, saveMe, saveOrRead, saveVisibility } from "./saveError";

describe("isUnauthorized (a 401 on a save: the person is signed out, the screen asks who is signed in again)", () => {
  it("is true for a 401 only", () => {
    expect(isUnauthorized(new ApiError("The server answered 401", 401))).toBe(true);
    for (const e of [new ApiError("x", 403), new ApiError("x", 422), new ApiError("x", 500), new ApiError("x", 0), new Error("401"), 401, null]) expect(isUnauthorized(e)).toBe(false);
  });
});

describe("saveError", () => {
  it("says the server's sentence for a refused value (422)", () => {
    expect(saveError(new ApiError("This handle is taken.", 422))).toBe("This handle is taken.");
  });
  it("says that saving did not work only where nothing can have been saved: a refusal", () => {
    expect(ACCOUNT.saveFailed).toBe("Saving did not work. Try again.");
    for (const e of [new ApiError("The server answered 422", 422), new ApiError("Not Found", 404), new ApiError("Too many requests", 429), new ApiError("Sign in first.", 401)]) {
      expect(saveError(e), String(e)).toBe(ACCOUNT.saveFailed);
    }
  });
  it("says we could not tell when the answer was lost, late or a failure of the server, or could not be read; also when the second look found the old value: a slow save can still come after it", () => {
    for (const e of [new NotSaved({}), new ApiError("Can't reach PanelSummary. Try again in a minute.", 0), new ApiError("The server answered 500", 500), new ApiError("The server answered 504", 504), new SyntaxError("Unexpected token <"), "nope"]) {
      expect(saveError(e), String(e)).toBe("We could not tell whether this was saved. Load this page again to see.");
    }
  });
});

const LOST = () => [new ApiError("Can't reach PanelSummary.", 0), new ApiError("The server answered 500", 500), new ApiError("The server answered 504", 504), new SyntaxError("Unexpected token <")];

describe("saveOrRead (a save nobody can vouch for: look again instead of guessing)", () => {
  it("a save that was answered is not looked up again", async () => {
    const read = vi.fn(async () => "read");
    await expect(saveOrRead(async () => "sent", read, () => true)).resolves.toBe("sent");
    expect(read).not.toHaveBeenCalled();
  });
  it("a refusal is thrown as it is: nothing was saved, so nothing is read again", async () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      const read = vi.fn(async () => "read");
      await expect(saveOrRead(async () => Promise.reject(new ApiError("no", status)), read, () => true)).rejects.toMatchObject({ status });
      expect(read).not.toHaveBeenCalled();
    }
  });
  it("a lost, late or failed answer: what the server has now is the answer", async () => {
    for (const e of LOST()) await expect(saveOrRead(async () => Promise.reject(e), async () => "now", (now) => now === "now"), String(e)).resolves.toBe("now");
  });
  it("the server still has something else: not saved so far, and the error carries what it has", async () => {
    const error = await saveOrRead(async () => Promise.reject(LOST()[0]), async () => "old", (now) => now === "new").catch((e) => e);
    expect(error).toBeInstanceOf(NotSaved);
    expect(error.now).toBe("old");
    expect(saveError(error)).toBe(ACCOUNT.saveUnclear);
  });
  it("the second look fails too: we cannot tell; one that says signed out or gone is told as that", async () => {
    for (const e of LOST()) {
      for (const again of LOST()) await expect(saveOrRead(async () => Promise.reject(e), async () => Promise.reject(again), () => true)).rejects.toBe(e);
      for (const status of [401, 404]) await expect(saveOrRead(async () => Promise.reject(e), async () => Promise.reject(new ApiError("no", status)), () => true)).rejects.toMatchObject({ status });
    }
  });
});

describe("saveMe and saveVisibility: what each reads again, and what counts as saved", () => {
  const user = (more: Partial<MeUser> = {}): MeUser => ({ id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "public", welcomed: false, handle_can_change_on: null, ...more });
  const me = (u: MeUser | null) => async () => ({ user: u, signup: "open", google: true, can_make: false, can_delete: false }) as Me;
  const lost = async () => Promise.reject(new ApiError("Can't reach PanelSummary.", 0));

  it("the account: each field that was sent is compared with what the server has", async () => {
    for (const patch of [{ default_visibility: "private" }, { handle: "sample_2" }, { name: "Sam" }, { welcomed: true }] as Partial<MeUser>[]) {
      await expect(saveMe(patch, lost, me(user(patch)))).resolves.toMatchObject(patch);
      const not = await saveMe(patch, lost, me(user())).catch((e) => e);
      expect(not).toBeInstanceOf(NotSaved);
      expect(not.now).toEqual(user());
    }
  });
  it("the account: nobody is signed in any more", async () => {
    await expect(saveMe({ name: "Sam" }, lost, me(null))).rejects.toMatchObject({ status: 401 });
  });
  it("a book: it is what the book itself says now", async () => {
    const book = (visibility: "public" | "private") => async () => ({ id: "b1", visibility }) as BookDetail;
    await expect(saveVisibility("b1", "public", lost as () => Promise<LibraryBook>, book("public"))).resolves.toBe("public");
    const not = await saveVisibility("b1", "public", lost as () => Promise<LibraryBook>, book("private")).catch((e) => e);
    expect(not).toBeInstanceOf(NotSaved);
    expect(not.now).toBe("private");
    // an answer that says nothing about it is taken as what was asked
    await expect(saveVisibility("b1", "private", async () => ({ id: "b1" }) as LibraryBook, book("public"))).resolves.toBe("private");
  });
});
