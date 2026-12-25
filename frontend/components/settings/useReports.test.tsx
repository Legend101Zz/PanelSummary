import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { stage } from "@/lib/testing/stage";
import { useReports } from "./useReports";

const server = vi.hoisted(() => ({ asks: 0, answers: [] as (() => Promise<unknown>)[] }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), getReports: () => (server.asks++, (server.answers.shift() ?? (async () => []))()) }));
beforeEach(() => void Object.assign(server, { asks: 0, answers: [] }));

function used(siteOwner: boolean, lost = vi.fn()) {
  let now!: ReturnType<typeof useReports>;
  const s = stage(({ siteOwner: is }: { siteOwner: boolean }) => ((now = useReports(is, lost)), null), { siteOwner });
  return { ...s, now: () => now, lost };
}

describe("useReports", () => {
  it("asks nothing for anybody but the site owner", async () => {
    const u = used(false);
    await u.settle();
    expect([server.asks, u.now().reports]).toEqual([0, undefined]);
    u.again({ siteOwner: true });
    await u.settle();
    expect([server.asks, u.now().reports]).toEqual([1, []]);
  });
  it("a list that is there stays when the next one does not come", async () => {
    server.answers = [async () => ["a"], async () => Promise.reject(new ApiError("x", 0))];
    const u = used(true);
    await u.settle();
    expect(await u.now().load()).toBeNull();
    await u.settle();
    expect(u.now().reports).toEqual(["a"]);
  });
  it("says that the first one did not come", async () => {
    server.answers = [async () => Promise.reject(new ApiError("x", 500))];
    const u = used(true);
    await u.settle();
    expect([u.now().reports, u.lost.mock.calls.length]).toEqual([null, 0]);
  });
  it("404: this is not the site owner any more, and the page looks who it is", async () => {
    server.answers = [async () => Promise.reject(new ApiError("Not Found", 404))];
    const u = used(true);
    await u.settle();
    expect(u.lost).toHaveBeenCalledTimes(1);
  });
  it("of two that overlap the newer one counts", async () => {
    let come = (_: unknown) => {};
    server.answers = [() => new Promise((r) => (come = r)), async () => ["new"]];
    const u = used(true);
    void u.now().load();
    await u.settle();
    come(["old"]);
    await u.settle();
    expect(u.now().reports).toEqual(["new"]);
  });
  it("a row can be changed here, when the server did it and no list came", async () => {
    server.answers = [async () => [{ book_id: "a", open: true }, { book_id: "b", open: true }]];
    const u = used(true);
    u.now().change("a", { open: false }); // no list yet
    await u.settle();
    u.now().change("a", { open: false });
    await u.settle();
    expect(u.now().reports).toEqual([{ book_id: "a", open: false }, { book_id: "b", open: true }]);
  });
});
