import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { stage } from "@/lib/testing/stage";
import { FEED, REPORT } from "@/lib/words";
import { Button, RadioList, Starburst, type RadioListProps } from "@/components/ui";
import { Modal } from "@/components/account/Modal";
import { ReportDialog } from "./ReportDialog";

const server = vi.hoisted(() => ({ sent: [] as unknown[][], answer: async (): Promise<unknown> => ({ ok: true }) }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), reportBook: (...what: unknown[]) => (server.sent.push(what), server.answer()) }));

beforeEach(() => void Object.assign(server, { sent: [], answer: async () => ({ ok: true }) }));

function open() {
  const onClose = vi.fn();
  const focused: string[] = [];
  const s = stage(ReportDialog, { bookId: "b1", onClose }, [], (el) => ({ focus: () => focused.push(el.type as string), querySelector: (what: string) => ({ focus: () => focused.push(what) }) }));
  const text = (role: string) => s.all("p").filter((p) => p.props.role === role).map((p) => p.props.children).join("");
  const reasons = () => s.props(RadioList as (props: RadioListProps<string>) => ReactNode)!;
  return {
    ...s,
    onClose,
    reasons,
    focused,
    choose: (reason: string) => reasons().onChange(reason),
    write: (note: string) => (s.all("textarea")[0].props.onChange as (e: unknown) => void)({ target: { value: note } }),
    submit: () => (s.all("form")[0].props.onSubmit as (e: unknown) => void)({ preventDefault: () => undefined }),
    problem: () => text("alert"),
    note: () => s.all("textarea")[0]?.props.value,
    left: () => s.all("span").find((x) => typeof x.props.children === "string" && /letters? left/.test(x.props.children)),
    words: () => JSON.stringify(s.tree()),
    close: () => s.props(Modal)!.onClose(),
  };
}

describe("reporting a manga", () => {
  it("offers three reasons with none chosen, a note, and what becomes of it", () => {
    const d = open();
    expect(d.props(Modal)!.label).toBe("Report this manga");
    expect(d.reasons().options.map((o) => o.label)).toEqual(["It copies a book it should not", "It is harmful or hateful", "Something else"]);
    expect(d.reasons().value).toBeNull();
    expect(d.words()).toContain("Say more, if you like");
    expect(d.words()).toContain("The site owner reads this. It does not say who sent it.");
    expect(d.props(Button)!.children).toBe("Send report");
  });

  it("sends the reason and the words once, and says thank you in place of the form", async () => {
    const d = open();
    d.choose("copyright");
    d.write("  It is in the shops.\n");
    d.draw();
    d.submit();
    d.submit(); // a double tap
    await d.settle();
    expect(server.sent).toEqual([["b1", "copyright", "It is in the shops."]]);
    expect(d.words()).toContain("Thank you. The site owner will look at it.");
    expect(d.all(Starburst)).toHaveLength(1);
    expect(d.focused).toEqual(["p"]);
    d.close();
    expect(d.onClose).toHaveBeenCalledWith(false);
  });

  it("does not close while it is being sent, so that what is said of it is heard", async () => {
    const d = open();
    let fail = (_: unknown) => {};
    server.answer = () => new Promise((_, no) => (fail = no));
    expect(d.props(Modal)!.busy).toBe(false);
    d.choose("other");
    d.write("Page 3");
    d.draw();
    d.submit();
    d.draw();
    expect(d.props(Modal)!.busy).toBe(true);
    fail(new ApiError("x", 0));
    await d.settle();
    expect([d.props(Modal)!.busy, d.problem(), d.note()]).toEqual([false, "We could not tell if this was sent. Try again.", "Page 3"]);
  });

  it("without a reason nothing is sent: it says so and goes to the reasons", async () => {
    const d = open();
    d.submit();
    await d.settle();
    expect([server.sent, d.problem(), d.focused]).toEqual([[], REPORT.choose, ["input"]]);
    d.choose("other");
    d.draw();
    expect(d.problem()).toBe("");
  });

  it.each([
    ["too many", new ApiError("Too many", 429), REPORT.failed],
    ["the server broke", new ApiError("x", 500), REPORT.unclear],
    ["no answer", new ApiError("x", 0), REPORT.unclear],
  ])("%s: the words stay, nothing is sent again by itself, and another press sends", async (_, error, says) => {
    const d = open();
    server.answer = async () => Promise.reject(error);
    d.choose("harmful");
    d.write("Page 3");
    d.draw();
    d.submit();
    await d.settle();
    expect([d.problem(), d.note(), d.reasons().value, server.sent.length]).toEqual([says, "Page 3", "harmful", 1]);
    server.answer = async () => ({ ok: true });
    d.submit();
    await d.settle();
    expect(server.sent).toHaveLength(2);
    expect(d.words()).toContain(REPORT.sent);
  });

  it("a manga that has gone meanwhile: says so, and whoever opened the dialog hears it when it closes", async () => {
    const d = open();
    server.answer = async () => Promise.reject(new ApiError("Book not found", 404));
    d.choose("other");
    d.draw();
    d.submit();
    await d.settle();
    expect(d.words()).toContain(FEED.gone);
    expect(d.onClose).not.toHaveBeenCalled();
    d.close();
    expect(d.onClose).toHaveBeenCalledWith(true);
  });

  it("stops at the letters the server takes, and counts when few are left", () => {
    const d = open();
    expect(d.all("textarea")[0].props.maxLength).toBe(300);
    d.write("a".repeat(249));
    d.draw();
    expect(d.left()!.props["data-off"]).toBe("");
    d.write("a".repeat(299));
    d.draw();
    expect(d.left()!.props).toMatchObject({ "data-off": undefined, children: "1 letter left" });
  });
});
