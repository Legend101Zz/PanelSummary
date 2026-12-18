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
