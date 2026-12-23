"use client";

import { useEffect, useRef, type RefObject } from "react";
import { flushSync } from "react-dom";
import { FLIP_EASING } from "@/components/book/flip";
import { translateOf } from "@/components/ui/paidGuard";
import { FADE_MS } from "./usePageDrag";

/** The slide to the next manga, when a key, a button or a notch of the wheel moves the list. A finger or a trackpad moves it by the browser's own scrolling. */
const SLIDE_MS = 280;

/** The list rests when it has not moved for this long and no finger is on it. */
const REST_MS = 200;

const inSlots = (box: HTMLElement) => box.querySelectorAll("[data-slot] > *");
/** The exact height of a slot: clientHeight is a whole number, and many slots further that is another card. */
const slotHeight = (box: HTMLElement) => box.querySelector("[data-slot]")!.getBoundingClientRect().height;

/**
 * The list and its slots, which are all as high as the list: which one is on the screen (`show`), and the way to another one (the answer:
 * `go(slot)`). `count`: how many there are, `current`: the one that is shown.
 */
export function useSlots(list: RefObject<HTMLElement | null>, count: number, current: number, show: (slot: number) => void, reduced: boolean): (to: number) => void {
  // ---- which one is on the screen
  useEffect(() => {
    const box = list.current!;
    const seenBy = new IntersectionObserver(
      // the place of the list now: what the observer saw can be a frame old, and a key may have moved the list since
      (entries) => entries.some((e) => e.intersectionRatio >= 0.6) && show(Math.round(box.scrollTop / slotHeight(box))),
      { root: box, threshold: 0.6 },
    );
    box.querySelectorAll("[data-slot]").forEach((slot) => seenBy.observe(slot));
    return () => seenBy.disconnect();
  }, [list, count, show]);

  // ---- The height changes: a phone is turned, its address bar comes or goes. If the slots grew with the list, the same pixels would be another manga.
  // So they have a height in pixels (--slot), and get the new one together with the new place, before anything is drawn. Not while a finger or its
  // momentum moves the list: a script must not touch it then. It waits until the list rests.
  useEffect(() => {
    const box = list.current!;
    let height = 0;
    let at = 0;
    let fingers = 0;
    let moving = false;
    let timer = 0;
    const fit = () => {
      const now = box.getBoundingClientRect().height;
      if (moving || now === height) return;
      height = now;
      box.style.setProperty("--slot", `${height}px`);
      box.scrollTop = at * height;
    };
    const restSoon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        moving = fingers > 0;
        fit();
      }, REST_MS);
    };
    const onScroll = () => {
      fit(); // a higher list has a smaller way to scroll, and near the end the browser corrects the place by itself: that is no movement
      at = Math.round(box.scrollTop / height);
      moving = true;
      restSoon();
    };
    const onLift = (e: TouchEvent) => {
      fingers = e.touches.length;
      if (moving) restSoon();
    };
    const onTouch = (e: TouchEvent) => {
      fingers = e.touches.length;
      // on what was touched: a turned page is taken out of the list, and the list never hears of the finger that lifts from it
      for (const type of ["touchend", "touchcancel"]) e.target!.addEventListener(type, onLift as (e: Event) => void);
    };
    const sized = new ResizeObserver(fit);
    fit();
    sized.observe(box);
    box.addEventListener("scroll", onScroll, { passive: true });
    box.addEventListener("touchstart", onTouch, { passive: true });
    return () => {
      sized.disconnect();
      box.removeEventListener("scroll", onScroll);
      box.removeEventListener("touchstart", onTouch);
      window.clearTimeout(timer);
    };
  }, [list]);

  // ---- by a key or a button: the list is there at once, and what is in it slides into place
  const go = (to: number) => {
    const box = list.current!;
    const slot = box.querySelector<HTMLElement>(`[data-slot="${to}"]`);
    if (!slot) return;
    const moving = box.querySelector(`[data-slot="${current}"] > *`);
    const from = slot.offsetTop - box.scrollTop + (moving ? translateOf(getComputedStyle(moving).transform).y : 0);
    box.scrollTop = slot.offsetTop;
    flushSync(() => show(to));
    // pressed again and again: never further away than the next card, which is all that is drawn
    const start = Math.max(-slot.offsetHeight, Math.min(slot.offsetHeight, from));
    for (const el of inSlots(box)) {
      el.getAnimations().forEach((a) => a.cancel());
      if (reduced) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS });
      else el.animate([{ transform: `translateY(${start}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: FLIP_EASING });
    }
  };

  // Tab ends a slide. The browser scrolls to what gets the focus, and it would look for a card that still slides where it is drawn, not where it stands.
  useEffect(() => {
    const onTab = (e: KeyboardEvent) => {
      if (e.key === "Tab") inSlots(list.current!).forEach((el) => el.getAnimations().forEach((a) => a.finish()));
    };
    window.addEventListener("keydown", onTab);
    return () => window.removeEventListener("keydown", onTab);
  }, [list]);

  // ---- A mouse wheel moves by notches, each far less than half a card, so the browser would snap the list back to where it was: here one notch is one
  // manga. A trackpad begins with small steps; it keeps the browser's own scrolling.
  const byWheel = useRef(go);
  byWheel.current = (by) => go(current + by);
  useEffect(() => {
    const box = list.current!;
    let last = -Infinity;
    let moved = -Infinity;
    let notched = false;
    const onWheel = (e: WheelEvent) => {
      if (e.timeStamp - last > 200) notched = e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50;
      last = e.timeStamp;
      if (!notched || e.ctrlKey || !e.deltaY) return;
      // the end in a low window scrolls first
      const inner = (e.target as Element).closest("[data-fill]");
      if (inner && (e.deltaY < 0 ? inner.scrollTop > 0 : inner.scrollTop + inner.clientHeight < inner.scrollHeight - 1)) return;
      e.preventDefault();
      if (e.timeStamp - moved < SLIDE_MS) return;
      moved = e.timeStamp;
      byWheel.current(Math.sign(e.deltaY));
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [list]);

  return go;
}
