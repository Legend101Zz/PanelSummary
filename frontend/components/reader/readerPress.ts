import { createPaidGate, type GateHost } from "@/components/ui/paidGuard";

/**
 * The press guard of the reader's paid buttons (Retry failed pages and Resume drawing): the book page's guard (components/ui/paidGuard.ts),
 * on the reader's own plain button. A tap in the right third turns the page 280 ms later, and an undrawn or failed page shows its button
 * in the middle of the stage, under a finger that may still be tapping; so a press is taken only when it began on the button at least
 * 400 ms after the button appeared (the page changed), moved or changed size, and a refused press shows the same "Press again to ..."
 * line as the book page (lib/words.ts PAID_AGAIN). The rules of the refusal and of the line are paidPress and createPaidGate's.
 * Pure: no DOM, no React. The browser side is ReaderPaidButton.tsx.
 */
export interface ReaderPress {
  /** A press began on the button at `at`: its own primary pointerdown, or its own fresh Enter or Space. */
  mark(at: number): void;
  /** The press will not end in a click on the button: the pointer was cancelled (a scroll took it), or left the button while held. */
  unmark(): void;
  /** A click at `now`; `settledAt` is the button's clock (when it last appeared, moved or changed size; null: not on the page). True: send. One click uses the press that began it. */
  click(now: number, settledAt: number | null): boolean;
  /** The button is not on the page: its line goes; the refusal is remembered. */
  away(): void;
  /** The button unmounts: nothing is taken any more. */
  dispose(): void;
}

export function createReaderPress(host: GateHost): ReaderPress {
  const gate = createPaidGate(host);
  let markAt: number | null = null;
  return {
    mark: (at) => void (markAt = at),
    unmark: () => void (markAt = null),
    click(now, settledAt) {
      const startedAt = markAt;
      markAt = null;
      return gate.press(now, settledAt, startedAt);
    },
    away: () => gate.away(),
    dispose: () => gate.dispose(),
  };
}
