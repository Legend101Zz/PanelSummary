/** Where the focus goes on the shelf for a key. null when the key is not a shelf key. */
export function moveOnShelf(index: number, key: string, perRow: number, count: number): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  const row = Math.max(1, perRow);
  const clamp = (n: number) => Math.min(last, Math.max(0, n));
  switch (key) {
    case "ArrowLeft":
      return clamp(index - 1);
    case "ArrowRight":
      return clamp(index + 1);
    case "ArrowUp":
      return clamp(index - row);
    case "ArrowDown":
      return clamp(index + row);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}

/** A stop's box on the shelf, in layout pixels (offsetTop, offsetLeft, offsetWidth, offsetHeight: no lift or tilt). */
export interface StopBox {
  top: number;
  left: number;
  width: number;
  height?: number;
}

/**
 * ArrowUp / ArrowDown: the stop on the line above or below whose horizontal centre is nearest the current stop's, so the
 * arrow keeps its column even from a short line. A line is the stops sharing a bottom edge (the row stands them on its
 * plank). At the top or bottom line, or with no such stop, it stays.
 */
export function stopOnNextLine(boxes: readonly StopBox[], index: number, dir: "up" | "down"): number {
  const current = boxes[index];
  if (!current) return index;
  const base = (b: StopBox) => b.top + (b.height ?? 0);
  const here = base(current);
  const SAME = 2; // px: rounding between stops on one line
  const lines = boxes.map(base).filter((y) => (dir === "up" ? y < here - SAME : y > here + SAME));
  if (lines.length === 0) return index;
  const target = dir === "up" ? Math.max(...lines) : Math.min(...lines);
  const centre = current.left + current.width / 2;
  let best = index;
  let distance = Infinity;
  boxes.forEach((b, i) => {
    if (Math.abs(base(b) - target) > SAME) return;
    const d = Math.abs(b.left + b.width / 2 - centre);
    if (d < distance) {
      best = i;
      distance = d;
    }
  });
  return best;
}

/**
 * The stop that holds the shelf's one tab stop (a book id, or "add" for the Add a book slot): the remembered stop while
 * it is still on the shelf, so polling that inserts or reorders books does not move it; else the first stop.
 */
export function rovingStop(stops: readonly string[], remembered: string | null): string | null {
  if (remembered !== null && stops.includes(remembered)) return remembered;
  return stops[0] ?? null;
}
