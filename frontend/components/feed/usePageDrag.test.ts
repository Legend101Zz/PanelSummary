import type { PointerEvent as ReactPointerEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stage } from "@/lib/testing/stage";
import { usePageDrag } from "./usePageDrag";

// The drag of a page with the events that a browser sends. What the browser itself does with a finger is looked at by scripts/look/feed-check.mjs.
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));

const sheet = { style: { transform: "" }, animate: vi.fn() };
const turn = vi.fn();
const surface = { clientWidth: 300, setPointerCapture: vi.fn() };
const event = (x: number, over: object = {}) => ({ pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: 100, currentTarget: surface, ...over }) as unknown as ReactPointerEvent<HTMLElement>;
const dragged = () => {
  let drag = undefined as unknown as ReturnType<typeof usePageDrag>;
  stage(() => ((drag = usePageDrag({ current: sheet as unknown as HTMLElement }, false, () => true, turn)), null), {});
  return drag;
};
beforeEach(() => {
  sheet.style.transform = "";
  turn.mockClear();
});

describe("usePageDrag", () => {
  it("the page goes with the finger, and turns when it is let go far enough", () => {
    const drag = dragged();
    drag.onPointerDown(event(250));
    drag.onPointerMove(event(130));
    expect(sheet.style.transform).toBe("translateX(-120px)");
    drag.onPointerUp(event(130));
    expect(sheet.style.transform).toBe("");
    expect(turn.mock.calls).toEqual([[1]]);
  });

  it("a second finger that comes and lifts does not end the drag of the first", () => {
    const drag = dragged();
    drag.onPointerDown(event(250));
    drag.onPointerMove(event(130));
    drag.onPointerDown(event(60, { pointerId: 2, isPrimary: false }));
    drag.onPointerUp(event(60, { pointerId: 2, isPrimary: false }));
    drag.onPointerCancel(event(60, { pointerId: 2, isPrimary: false }));
    expect(turn).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe("translateX(-120px)");
    drag.onPointerUp(event(130));
    expect(turn).toHaveBeenCalledTimes(1);
  });

  it("a mouse button that was let go outside the page is noticed when the mouse comes back: the page does not stick to it", () => {
    const drag = dragged();
    drag.onPointerDown(event(250));
    drag.onPointerMove(event(130, { buttons: 0 }));
    drag.onPointerMove(event(60, { buttons: 0 }));
    expect(sheet.style.transform).toBe("");
    drag.onPointerUp(event(60));
    expect(turn).not.toHaveBeenCalled();
  });
});
