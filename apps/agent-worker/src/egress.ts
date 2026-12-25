/**
 * Records every outbound HTTP host the worker process calls. The acceptance
 * check reads this to prove that only the MiniMax API was contacted (and so
 * that no image-generation endpoint was ever called).
 */
const counts = new Map<string, number>();
let installed = false;

export function countEgress(key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/** `count` gets each host and path; the process of an own-key run (relay-child.mjs) hands them to the worker. */
export function installEgressRecorder(count = countEgress): void {
  if (installed) return;
  installed = true;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    try {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(url);
      count(`${parsed.host}${parsed.pathname}`);
    } catch {
      count("<unparsed>");
    }
    return original(input, init);
  }) as typeof fetch;
}

export function egressSnapshot(): Record<string, number> {
  return Object.fromEntries([...counts.entries()].sort());
}
