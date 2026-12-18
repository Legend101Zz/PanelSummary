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

/**
 * The stop that holds the shelf's one tab stop (a book id, or "add" for the Add a book slot): the remembered stop while
 * it is still on the shelf, so polling that inserts or reorders books does not move it; else the first stop.
 */
export function rovingStop(stops: readonly string[], remembered: string | null): string | null {
  if (remembered !== null && stops.includes(remembered)) return remembered;
  return stops[0] ?? null;
}
