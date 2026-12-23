import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, generateEdition, getMe } from "@/lib/api";

const answer = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = async (body: unknown, status = 409): Promise<ApiError> => {
  vi.stubGlobal("fetch", vi.fn(async () => answer(body, status)));
  return generateEdition("b1").then(
    () => Promise.reject(new Error("it was not refused")),
    (e) => e as ApiError,
  );
};
afterEach(() => vi.unstubAllGlobals());

describe("a refusal with a code", () => {
  it("carries the server's sentence, the code and the time the day ends", async () => {
    const e = await refused({ detail: { code: "FREE_RUN_TODAY", message: "You can start one free manga a day, and you started one today.", resets_at: "2026-12-23T00:00:00Z" } });
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 409, code: "FREE_RUN_TODAY", resetsAt: "2026-12-23T00:00:00Z", message: "You can start one free manga a day, and you started one today." });
  });
  it("without a time there is none", async () => {
    const e = await refused({ detail: { code: "FREE_PAGES_OUT", message: "You used your 10 free pages.", resets_at: null } });
    expect(e.code).toBe("FREE_PAGES_OUT");
    expect(e.resetsAt).toBeUndefined();
  });
  it("a plain sentence, a list and an answer that is not JSON have no code, and read as before", async () => {
    const plain = await refused({ detail: "This edition is not waiting for a plan review." });
    expect([plain.message, plain.code, plain.resetsAt]).toEqual(["This edition is not waiting for a plan review.", undefined, undefined]);
    const scope = await refused({ detail: { message: "Too long", blocking_reasons: ["This selection has 20,000 words."] } }, 422);
    expect([scope.message, scope.code]).toEqual(["Too long. This selection has 20,000 words.", undefined]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 502 })));
    await expect(generateEdition("b1")).rejects.toMatchObject({ status: 502, message: "The server answered 502", code: undefined });
  });
  it("no answer has no code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
    await expect(getMe()).rejects.toMatchObject({ status: 0, code: undefined });
  });
});
