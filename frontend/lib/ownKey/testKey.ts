import { PAIRS, usableKey, type PairId } from "./pairs";
import { ask, readText, refusal } from "./relayTab";

export type KeyAnswer = "works" | "wrong" | "no-credit" | "limit" | "unreachable";

/** Asks for one short answer with this key, once. A text that can't be a key is "wrong" without a request. */
export async function testKey(pair: PairId, key: string): Promise<KeyAnswer> {
  const good = usableKey(key);
  if (!good) return "wrong";
  const body = {
    model: PAIRS[pair].model,
    max_tokens: 16,
    // As in a real run on this model: it refuses a request that turns thinking off.
    thinking: { type: "adaptive" },
    output_config: { effort: "low" },
    messages: [{ role: "user", content: "Say hello." }],
  };
  try {
    const res = await ask(PAIRS[pair], good, JSON.stringify(body), AbortSignal.timeout(30_000), fetch);
    const text = await readText(res);
    if (res.ok) {
      const answer = JSON.parse(text);
      // 16 tokens can all go into thinking: then the content may be empty, but the answer still says that it was written.
      if (answer.type === "message" && answer.role === "assistant" && (answer.content?.length > 0 || answer.usage?.output_tokens > 0)) return "works";
    }
    const [status, type] = refusal(text, res.ok ? undefined : res.status);
    if (status === 402) return "no-credit";
    if (status === 429 || type === "rate_limit_error") return "limit";
    // A 403 without MiniMax's own type can be a firewall on the way: it says nothing about the key.
    if (status === 401 || type === "authentication_error" || type === "permission_error") return "wrong";
  } catch {} // no connection, no answer in time, or a 200 that is not JSON
  return "unreachable";
}
