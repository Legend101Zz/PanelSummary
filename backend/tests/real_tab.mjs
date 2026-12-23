// One browser for test_relay.py: the site's own frontend/lib/ownKey/relayTab.ts, run by Node as it is, in as many pages as the test opens.
// The pages share one cookie, as the pages of a browser do. `fetch` is made up here: no request leaves this process but the socket to the
// API of the test. The test writes one JSON line for each thing to do, and reads one for each thing that happens.
import { createInterface } from "node:readline";

const [module, url, origin] = process.argv.slice(2);
const { connectRelay } = await import(module);
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const frame = (type, rest) => `event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`;

const A_MOMENT = 20; // milliseconds that a browser's own database takes for the key
let cookie = "";
const pages = {};
const things = {
  /** Somebody signs in: from now on every new connection of this browser carries their session. */
  cookie: ({ session }) => void (cookie = `ps_session=${session}`),
  /** A page that was loaded for this person, with a key of theirs. Its provider says which page asked, and what it was asked. */
  open({ page, person, key }) {
    const sockets = [];
    class Socket extends WebSocket {
      constructor(address) {
        super(address, { headers: { origin, cookie } });
        sockets.push(this);
      }
    }
    const answer = async (_url, { body, headers }) => {
      say({ page, event: "request", key: headers.authorization.replace("Bearer ", "") });
      const text = JSON.stringify({ drawn_by: page, for: JSON.parse(body).system });
      return new Response(frame("message_start", {}) + frame("content_block_delta", { delta: { text } }) + frame("message_stop"), {
        headers: { "content-type": "text/event-stream" },
      });
    };
    const relay = connectRelay({
      url, person, getKey: () => new Promise((resolve) => setTimeout(resolve, A_MOMENT, key)), fetchImpl: answer, WebSocketImpl: Socket,
      onState: (state) => say({ page, event: state }),
      onRun: (run) => say({ page, event: "run", run }),
    });
    pages[page] = { close: relay.close, lose: () => sockets.at(-1).close() };
  },
  /** The connection is lost, and the page makes a new one by itself. */
  lose: ({ page }) => pages[page].lose(),
  close: ({ page }) => pages[page].close(),
};
say({ event: "ready" });
for await (const line of createInterface({ input: process.stdin })) {
  const { thing, ...rest } = JSON.parse(line);
  things[thing](rest);
}
process.exit(0);
