import { ApiError, type WhoPays } from "@/lib/api";
import { OWN_KEY, SOMEONE_ELSE } from "@/lib/words";
import type { Ready, Relay } from "./RelayProvider";

type Started = { edition: { id: string; book_id: string } };

const NOT_SENT: Record<Exclude<Ready, "open">, ConstructorParameters<typeof ApiError>> = {
  "no-key": [OWN_KEY.noKey, 412, { code: "NO_KEY_HERE" }],
  "no-line": [OWN_KEY.notConnected, 412, { code: "NOT_CONNECTED" }],
  "no-answer": [OWN_KEY.noAnswer, 412, { code: "NOT_CONNECTED" }],
  gone: [OWN_KEY.signedOut, 412, { code: "SIGNED_OUT" }],
  other: [SOMEONE_ELSE.notStarted, 412, { code: "SIGNED_OUT" }],
};

/**
 * Sends a paid request. On the person's own key it waits until our server can reach this tab, because the run stops when it finds none; and once it
 * has started, this tab draws it. When it can't go out nothing was started, and that is a refusal like one of the server.
 */
export async function sendWith<T extends Started>(relay: Pick<Relay, "ready" | "start">, who: WhoPays | undefined, send: () => Promise<T>): Promise<T> {
  if (who?.lane !== "own_key") return send();
  const ready = await relay.ready();
  if (ready !== "open") throw new ApiError(...NOT_SENT[ready]);
  const started = await send();
  relay.start({ edition_id: started.edition.id, book_id: started.edition.book_id });
  return started;
}
