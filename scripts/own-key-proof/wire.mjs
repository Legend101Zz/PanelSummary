/**
 * Stands between two of our servers and writes down what they say to each other, both ways, as it is on the wire.
 */
import { appendFileSync } from "node:fs";
import { connect, createServer } from "node:net";

/** `to`: the port of the server that answers. `asked` and `answered`: a file for each direction, one entry for each connection. */
export async function recordWire({ to, asked, answered }) {
  const open = new Set();
  const server = createServer((client) => {
    const target = connect(to, "127.0.0.1");
    for (const [from, into, file] of [[client, target, asked], [target, client, answered]]) {
      const parts = [];
      open.add(from);
      from.on("data", (part) => parts.push(part));
      from.on("error", () => into.destroy());
      from.on("close", () => {
        open.delete(from);
        appendFileSync(file, Buffer.concat([Buffer.from("\n>>> connection\n"), ...parts])); // whole: two connections do not mix
      });
      from.pipe(into);
    }
  });
  await new Promise((ready, failed) => server.once("error", failed).listen(0, "127.0.0.1", ready));
  return {
    port: server.address().port,
    async close() {
      server.close();
      const closed = [...open].map((socket) => new Promise((done) => socket.once("close", done)));
      for (const socket of open) socket.destroy();
      await Promise.all(closed);
    },
  };
}
