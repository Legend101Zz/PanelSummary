/** How long the page number has to stand still before the next pictures are asked for. */
export const REST_MS = 150;

/**
 * Ask for pictures at once on the first change after a rest, and otherwise only when the changes stop. A held arrow key turns
 * many pages a second: each would ask for three pictures, and the server refuses a reader who asks that fast.
 */
export function afterRest(ask: (page: number) => void, ms: number = REST_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: number | null = null;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
    waiting = null;
  };
  return {
    change(page: number): void {
      if (timer === undefined) ask(page);
      else waiting = page;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const last = waiting;
        stop();
        if (last !== null) ask(last);
      }, ms);
    },
    stop,
  };
}
