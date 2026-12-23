/**
 * The person's browser: the site's own frontend/lib/ownKey/relayTab.ts, run by Node as it is (from version 22.18 on). It is
 * none of our servers, and it writes no file. run.mjs gives it one line of JSON for each thing to do, on its input. The key is
 * in one of them, so it is in no argument and no environment. It answers with a line for each thing that happens.
 */
import { createInterface } from "node:readline";

import { connectRelay } from "../../frontend/lib/ownKey/relayTab.ts";

const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
let page; // the one that is open

const things = {
  open({ url, origin, cookie, person, key }) {
    page?.close();
    class Socket extends WebSocket {
      constructor(address) {
        super(address, { headers: { origin, cookie } }); // a browser adds these two by itself
      }
    }
    page = connectRelay({
      url, person, getKey: async () => key, WebSocketImpl: Socket,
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
