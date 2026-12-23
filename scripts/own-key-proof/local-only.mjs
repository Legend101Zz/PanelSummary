/**
 * Node loads this before the program itself (node --import): the harness, and the real worker, whose code is not changed.
 *
 * 1. Nothing leaves this machine. A connection, a name lookup or a datagram to anywhere else throws. With PROOF_MAY_REACH
 *    ("8123,8124") only these ports of this machine are open, so no log and no copy can go to another local program.
 * 2. With PROOF_PROVIDER, a request to MiniMax goes to that address instead, as it is. The worker has no setting for the
 *    provider's address, and must not get one: it could send the site's key to a wrong place.
 *
 * PROOF_GUARD_LOG gets one line for the guard's test of itself and one for every try that was refused afterwards.
 */
import dgram from "node:dgram";
import dns from "node:dns";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import path from "node:path";

const { PROOF_FOLDER, PROOF_MAY_REACH, PROOF_PROVIDER, PROOF_GUARD_LOG, PROOF_WORD } = process.env;
const PROVIDER = "https://api.minimax.io";
const LOCAL = new Set(["127.0.0.1", "localhost", "::1"]);
const ports = PROOF_MAY_REACH?.split(",").map(Number);

const note = (line) => PROOF_GUARD_LOG && appendFileSync(PROOF_GUARD_LOG, `${JSON.stringify(line)}\n`);
let testing = false;
function refuse(what) {
  if (!testing) {
    note({ refused: what });
    console.error(`own-key proof: REFUSED ${what}`);
  }
  throw Object.assign(new Error(`own-key proof: ${what} is not allowed here`), { code: "PROOF_REFUSED" });
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]; // net.connect() hands its arguments over in a list
  const to = first !== null && typeof first === "object" ? first : /^\d+$/.test(first) ? { port: first, host: args[1] } : { path: first };
  if (to.path) {
    // tsx asks for one in its temporary folder, for its watch mode. In the run's own folder nobody else can listen.
    if (PROOF_FOLDER && to.path.startsWith(PROOF_FOLDER + path.sep)) return connect.apply(this, args);
    refuse(`the socket file ${to.path}`);
  }
  const host = typeof to.host === "string" ? to.host : "localhost";
  if (!LOCAL.has(host) || (ports && !ports.includes(Number(to.port)))) refuse(`a connection to ${host}:${to.port}`);
  return connect.apply(this, args);
};
for (const names of [dns, dns.promises]) {
  for (const name of Object.keys(names).filter((key) => /^(lookup|resolve|reverse)/.test(key))) {
    const original = names[name];
    names[name] = (host, ...rest) => (LOCAL.has(host) ? original.call(names, host, ...rest) : refuse(`a lookup of ${host}`));
  }
}
for (const name of ["send", "connect"]) dgram.Socket.prototype[name] = () => refuse("a datagram");

const fetchAsItIs = globalThis.fetch;
if (PROOF_PROVIDER) {
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.origin !== PROVIDER) return fetchAsItIs(input, init);
    const there = new URL(url.pathname + url.search, PROOF_PROVIDER);
    return fetchAsItIs(input instanceof Request ? new Request(there, input) : there, init);
  };
}
syncBuiltinESMExports();

// The guard tries itself before the program starts: each of these must be refused, or nothing starts. The addresses
// belong to nobody (RFC 5737 and RFC 2606).
testing = true;
const isRefused = async (attempt) => {
  try {
    await attempt();
  } catch (error) {
    return [error, error.cause].some((reason) => reason?.code === "PROOF_REFUSED");
  }
  return false;
};
const tests = {
  connection: () => net.connect(443, "192.0.2.1"),
  lookup: () => dns.promises.lookup("example.invalid"),
  datagram: () => dgram.createSocket("udp4").unref().send("x", 53, "192.0.2.1"),
  fetch: () => fetchAsItIs("https://192.0.2.1/"),
};
for (const [name, attempt] of Object.entries(tests)) if (!(await isRefused(attempt))) throw new Error(`own-key proof: the guard let a ${name} through`);
testing = false;
note({ guard: "tested itself", refused: Object.keys(tests).length });
if (PROOF_WORD) console.log(`own-key proof: nothing leaves this machine from here (${PROOF_WORD})`);
