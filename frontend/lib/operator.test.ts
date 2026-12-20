import { describe, expect, it } from "vitest";
import type { MeUser } from "@/lib/api";
import { showOperatorHints } from "./operator";

const user = (role: "owner" | "member"): MeUser => ({
  id: "u1",
  name: "Sample",
  handle: "sample",
  email: "reader@example.test",
  role,
  default_visibility: "public",
  welcomed: true,
  handle_can_change_on: null,
});

describe("showOperatorHints: who is told where the server and the key live", () => {
  it("the owner role is, wherever the page is served from", () => {
    expect(showOperatorHints({ status: "ready", user: user("owner") }, "panelsummary.example")).toBe(true);
    expect(showOperatorHints({ status: "ready", user: user("owner") }, "localhost")).toBe(true);
    expect(showOperatorHints({ status: "ready", user: user("owner") }, null)).toBe(true);
  });
  it("a member and a guest are not, even on this computer", () => {
    for (const host of ["localhost", "127.0.0.1", "panelsummary.example"]) {
      expect(showOperatorHints({ status: "ready", user: user("member") }, host)).toBe(false);
      expect(showOperatorHints({ status: "ready", user: null }, host)).toBe(false);
    }
  });
  it("an unanswered server is, only when the page is served from localhost or 127.0.0.1", () => {
    expect(showOperatorHints({ status: "offline", user: null }, "localhost")).toBe(true);
    expect(showOperatorHints({ status: "offline", user: null }, "127.0.0.1")).toBe(true);
    expect(showOperatorHints({ status: "offline", user: null }, "panelsummary.example")).toBe(false);
    expect(showOperatorHints({ status: "offline", user: null }, "localhost.example")).toBe(false);
    expect(showOperatorHints({ status: "offline", user: null }, null)).toBe(false);
    expect(showOperatorHints({ status: "offline", user: null }, undefined)).toBe(false);
  });
  it("while we do not know who this is, nobody is told, even on localhost", () => {
    expect(showOperatorHints({ status: "loading", user: null }, "localhost")).toBe(false);
  });
});
