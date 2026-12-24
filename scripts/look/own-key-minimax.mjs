/**
 * MiniMax, as the browser of own-key-check.mjs sees it: an https server on this machine. Chrome is told that api.minimax.io is here
 * (`rule`), so the page asks the address that it always asks, under its own policy, and nothing goes out. Each question goes on to the fake
 * provider of the proof (scripts/own-key-proof), and its answer comes back piece by piece, as slowly as `pace.ms` says.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";

const HOST = "api.minimax.io";
const PIECES = 40; // a slow answer comes in this many
const HELLO = { type: "message", role: "assistant", content: [{ type: "text", text: "Hello" }], usage: { output_tokens: 1 } };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** `folder`: for the certificate, which only this Chrome is told to accept. `tested()` is called when Settings tests a key: that question has no tools. */
export async function startMiniMax({ provider, folder, web }) {
  const [key, cert] = [join(folder, "minimax-key.pem"), join(folder, "minimax-cert.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${HOST}`, "-keyout", key, "-out", cert], { stdio: "ignore" });
  const pace = { ms: 0 };
  const seen = { open: 0, tests: 0, strange: [] };
  const allow = { "access-control-allow-origin": web, "access-control-allow-headers": "authorization, content-type, x-api-key, anthropic-version, anthropic-beta", "access-control-allow-methods": "POST" };
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, async (request, response) => {
    if (request.method === "OPTIONS") return response.writeHead(204, allow).end();
    if (request.headers.cookie || request.url !== "/anthropic/v1/messages") seen.strange.push(`${request.method} ${request.url}${request.headers.cookie ? " with a cookie" : ""}`);
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = Buffer.concat(parts);
    if (!JSON.parse(body).tools) {
      seen.tests += 1;
      return response.writeHead(200, { ...allow, "content-type": "application/json" }).end(JSON.stringify(HELLO));
    }
    const gone = new AbortController();
    response.once("close", () => gone.abort());
    seen.open += 1;
    try {
      const { connection: _c, host: _h, "content-length": _l, "accept-encoding": _e, ...headers } = request.headers;
      const answer = await fetch(`http://127.0.0.1:${provider.port}${request.url}`, { method: "POST", headers, body, signal: gone.signal });
      response.writeHead(answer.status, { ...allow, "content-type": answer.headers.get("content-type") });
      if (!pace.ms) for await (const chunk of answer.body) response.write(chunk);
      else {
        const all = Buffer.from(await answer.arrayBuffer());
        const size = Math.ceil(all.length / PIECES);
        for (let at = 0; at < all.length && !gone.signal.aborted; at += size) {
          response.write(all.subarray(at, at + size));
          await sleep(pace.ms / PIECES);
        }
      }
      response.end();
    } catch {
      response.destroy(); // the tab went away, or the provider holds the answer back and has ended
    } finally {
      seen.open -= 1;
    }
  });
  await new Promise((ready, failed) => server.once("error", failed).listen(0, "127.0.0.1", ready));
  return {
    pace,
    seen,
    /** For --host-resolver-rules: MiniMax is here, and there is no other host but this machine. */
    rule: `MAP ${HOST} 127.0.0.1:${server.address().port} , MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1`,
    close: () => new Promise((closed) => (server.close(closed), server.closeAllConnections())),
  };
}
