/**
 * The person's browser: the site's own frontend/lib/ownKey/relayTab.ts, run by Node as it is (from version 22.18 on). It is
 * none of our servers, and it writes no file. run.mjs gives it one line of JSON for each thing to do, on its input. The key is
 * in one of them, so it is in no argument and no environment. It answers with a line for each thing that happens.
 */
import { createInterface } from "node:readline";

import { connectRelay } from "../../frontend/lib/ownKey/relayTab.ts";

const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
let page; // the one that is open

/**
 * Node's fetch forgets its signal at the first garbage collection after the answer began, so a call that was stopped would go
 * on at the provider. A browser's fetch does not. Here the answer ends with the signal, whatever Node remembers.
 */
async function fetchAsInABrowser(url, init) {
  const response = await fetch(url, init);
  const reader = response.body.getReader();
  const body = new ReadableStream({
    start(answer) {
      init.signal.addEventListener("abort", () => {
        answer.error(init.signal.reason);
        reader.cancel().catch(() => {});
      });
    },
    async pull(answer) {
      const { value, done } = await reader.read();
      if (done) answer.close();
      else answer.enqueue(value);
    },
  });
  return new Response(body, response);
}

const things = {
  /** `blind`: a fault for the proof to find. This tab does not see a key in an answer, and hands it on. */
  open({ url, origin, cookie, person, key, blind }) {
    page?.close();
    const UNSEEN = "a-key-that-this-tab-does-not-see";
    class Socket extends WebSocket {
      constructor(address) {
        super(address, { headers: { origin, cookie } }); // a browser adds these two by itself
      }
      send(text) {
        super.send(blind ? text.replaceAll(UNSEEN, key) : text);
      }
    }
    const askBlindly = async (...request) => {
      const response = await fetchAsInABrowser(...request);
      return new Response(response.ok ? (await response.text()).replaceAll(key, UNSEEN) : response.body, response);
    };
    page = connectRelay({
      url, person, getKey: async () => key, fetchImpl: blind ? askBlindly : fetchAsInABrowser, WebSocketImpl: Socket,
      onState: (state) => say({ state }),
      onRun: (run) => say({ run }),
      onCall: ({ calls }) => say({ calls }),
    });
  },
  close() {
    page?.close();
    say({ state: "left" });
  },
};
for await (const line of createInterface({ input: process.stdin })) {
  const { thing, ...rest } = JSON.parse(line);
  things[thing](rest);
}
