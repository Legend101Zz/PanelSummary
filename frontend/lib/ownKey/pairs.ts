/** The models a person can draw with on their own key. The list is fixed here: no server can add an address or a header to it. */
export type PairId = "minimax-flash";

export interface Pair {
  readonly provider: "MiniMax";
  readonly label: "MiniMax M3.1 Flash";
  readonly model: "MiniMax-M3.1-Flash-Preview";
  /** The full address. The Content Security Policy allows this one and no other of its host. */
  readonly url: "https://api.minimax.io/anthropic/v1/messages";
  /** The header that carries the key. MiniMax takes this one from a web page; it refuses x-api-key and Anthropic's own headers there. */
  auth(key: string): Record<string, string>;
}

export const PAIRS: Readonly<Record<PairId, Pair>> = Object.freeze({
  "minimax-flash": Object.freeze({
    provider: "MiniMax",
    label: "MiniMax M3.1 Flash",
    model: "MiniMax-M3.1-Flash-Preview",
    url: "https://api.minimax.io/anthropic/v1/messages",
    auth: (key: string) => ({ authorization: `Bearer ${key}` }),
  } as const),
});

/**
 * A browser keeps the last text that a regular expression matched, and every script of the page can read it (RegExp.input). So whatever matches
 * the key, or a text that may quote it, calls this right after: the empty text takes its place.
 */
export const forget = (): void => void /^/.test("");

/** The key without the space around it, or null when it can't be one: a Bearer token has these characters only (RFC 6750). */
export function usableKey(key: unknown): string | null {
  const text = typeof key === "string" ? key.trim() : "";
  const good = /^[\w.~+/-]{16,}=*$/.test(text);
  forget();
  return good ? text : null;
}
