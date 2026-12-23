/**
 * What a person does in a run: they sign in, upload a book and start its manga. With a key of their own they also have the
 * site open in a browser (tab.mjs), and press "Keep drawing" when the run has stopped.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import { inFolder, problems, start, until } from "./processes.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WITH_MY_KEY = { lane: "own_key", pair: "minimax-flash" };
const MOST_STOPS = 9; // the API lets a person start ten times a day
const ON_THE_WAY_MS = 3000; // a call that the tab had already when Stop was pressed
const WAIT_S = 840; // for a manga, or for its next stop

/** The word through every way a request can carry something: the recording must have each. */
export const WAYS = ["address", "header", "body", "refused-body", "socket-text", "socket-bytes", "socket-unread"];

async function sayTheWordOnSockets(servers, word) {
  const address = `${servers.api.replace("http", "ws")}/own-key-proof`;
  await new Promise((done, failed) => {
    const socket = new WebSocket(`${address}/deaf-socket`); // it reads nothing, and closes after a moment
    socket.onopen = () => socket.send(`${word}-socket-unread`);
    socket.onclose = done;
    socket.onerror = () => failed(new Error("the deaf test socket of the recorder did not open"));
  });
  await new Promise((done, failed) => {
    const socket = new WebSocket(`${address}/socket`);
    let answers = 0;
    socket.onopen = () => {
      socket.send(`${word}-socket-text`);
      socket.send(Buffer.from(`${word}-socket-bytes`));
    };
    socket.onmessage = () => (answers += 1) === 2 && socket.close(1000);
    socket.onclose = () => (answers === 2 ? done() : failed(new Error("the test socket of the recorder closed early")));
    socket.onerror = () => failed(new Error("the test socket of the recorder did not open"));
  });
}

/**
 * The person's browser. It is a process of its own that is none of our servers, so it has nowhere to write, and what it
 * prints is read here and goes into no file. Its requests for MiniMax go to the fake provider. It has no file for the notes of
 * its guard either: the guard prints what it refuses, and nothing else may be printed there. So each such line is a problem.
 */
function openBrowser(servers, provider, { person, session, key, blind }) {
  const flags = ["--import", pathToFileURL(path.join(HERE, "local-only.mjs")).href, "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON"]; // Node's advice for the site's package.json
  const { child } = start("tab", process.execPath, [...flags, path.join(HERE, "tab.mjs")], {
    HOME: "/nonexistent",
    TMPDIR: "/nonexistent",
    PROOF_MAY_REACH: `${new URL(servers.api).port},${provider.port}`,
    PROOF_PROVIDER: `http://127.0.0.1:${provider.port}`,
  }, { talks: true });
  const events = [];
  createInterface({ input: child.stdout }).on("line", (line) => events.push(JSON.parse(line)));
  createInterface({ input: child.stderr }).on("line", (line) => {
    const problem = `the tab: ${line.replaceAll(key, "(the user's key)")}`;
    if (line && !problems.includes(problem)) problems.push(problem);
  });
  const tell = (line) => child.stdin.write(`${JSON.stringify(line)}\n`);
  const isNow = (state) => until(`the tab to be ${state}`, 60, () => events.findLast((event) => event.state)?.state === state);
  return {
    async open() {
      tell({ thing: "open", url: `${servers.api.replace("http", "ws")}/relay`, origin: servers.web, cookie: `${session.cookie}=${session.token}`, person, key, blind });
      await isNow("open");
    },
    async close() {
      tell({ thing: "close" });
      await isNow("left");
    },
  };
}

/** All that the person reads about a run that has ended: the errors, the messages and the events of its last job. */
const toldOf = (now) =>
  [now.error, now.job?.error, now.job?.message, ...(now.job?.events ?? []).map(({ message }) => message), ...now.pages.map(({ error }) => error)].filter(Boolean);

/**
 * Draws the manga of `book`, which has `pages` pages, as `who` (a sample person of app/dev_session.py). `story` (stories.mjs):
 * what happens on the way. Answers the manga and each stop on the way: its code and the words that the person read.
 */
export async function drawOneManga({ servers, provider, runPython, book, pages, word, userKey, ownKey, plant, story, who }) {
  const sessionFile = inFolder("session.json");
  await runPython("session", ["-m", "app.dev_session", who, "--out", sessionFile], { DEV_SESSIONS: "1" });
  const session = JSON.parse(readFileSync(sessionFile, "utf8"));
  const send = (address, init = {}) =>
    fetch(servers.api + address, { ...init, headers: { cookie: `${session.cookie}=${session.token}`, origin: servers.web, "x-proof": `${word}-header`, ...init.headers } });
  const api = async (address, init) => {
    const response = await send(address, init);
    if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${address}: ${response.status} ${(await response.text()).slice(0, 300)}`);
    return response.json();
  };
  const press = (address, body) => api(address, { method: "POST", ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });

  await sayTheWordOnSockets(servers, word);
  const large = await send("/own-key-proof", { method: "POST", body: "x".repeat(100_000) + `${word}-refused-body` });
  if (large.status !== 413) problems.push(`the API answered a too large body with ${large.status}, not 413: the recording of refused bodies is not tested`);

  const form = new FormData(); // the word as a comment at the end of the PDF: so it is also in the stored file
  form.append("file", new File([readFileSync(book), `\n%${word}-body\n`], `${word}.pdf`, { type: "application/pdf" }));
  const uploaded = (await api("/upload", { method: "POST", body: form })).book;
  await until("the reading of the PDF", 120, async () => {
    const { status } = await api(`/books/${uploaded.id}`);
    if (status === "failed") throw new Error("the PDF could not be read");
    return status === "parsed";
  });
  if (plant === "request") await send(`/books/${uploaded.id}`, { headers: { authorization: `Bearer ${userKey}` } });

  let tab;
  if (ownKey) {
    const { user } = await api("/auth/me");
    tab = openBrowser(servers, provider, { person: user.id, session, key: userKey, blind: plant === "trace" });
    await tab.open();
  }
  const { edition } = await press(`/books/${uploaded.id}/editions`, ownKey && WITH_MY_KEY);
  const address = `/editions/${edition.id}`;
  const ended = async () => {
    const now = await api(address);
    return ["complete", "completed_with_failures", "failed", "cancelled"].includes(now.status) && now.job?.finished_at && now;
  };
  let stoppedAt = Infinity;
  const pressStop = async () => {
    await press(`${address}/cancel`);
    stoppedAt = Date.now();
  };
  /** One more call with the ticket of the run, as the worker would send it. Answers the status. */
  const askAsTheWorker = async () => {
    const ticket = readFileSync(inFolder("wire-asked.txt"), "latin1").match(/relay-v1\|[^"]+/g).at(-1);
    return (await fetch(`${servers.api}/internal/relay/v1/messages`, { method: "POST", headers: { "x-api-key": ticket }, body: "{}" })).status;
  };
  let played;
  const playWhenHeld = () => {
    if (provider.held) played ??= story.play({ provider, tab, pressStop, askAsTheWorker }).catch((error) => problems.push(error.message));
  };

  const stops = [];
  let manga;
  for (;;) {
    manga = await until("the manga", WAIT_S, () => (playWhenHeld(), ended()));
    if (!manga.provider_stop || manga.status !== "failed" || !tab || stops.length === MOST_STOPS) break;
    const ready = manga.pages.filter((page) => page.status === "accepted").map((page) => `page ${page.page_number}`);
    stops.push({ code: manga.provider_stop.code, said: manga.error, told: toldOf(manga), ready, calls: provider.calls.length });
    await played;
    await tab.open(); // the server has closed the socket when the run stopped
    await press(`${address}/resume`, WITH_MY_KEY);
  }
  await played;
  if (story && !played) problems.push("the story did not come to its page");
  for (const { ready, calls } of stops) {
    const again = ready.filter((goal) => provider.calls.slice(calls).some((call) => call.goal === goal));
    if (again.length > 0) problems.push(`the provider was asked again for what was ready: ${again.join(", ")}`);
  }
  const afterStop = provider.calls.filter(({ at }) => at > stoppedAt + ON_THE_WAY_MS).length;
  if (ownKey && afterStop > 0) problems.push(`${afterStop} calls came to the provider after Stop`);
  const blamed = [...stops.flatMap(({ told }) => told), ...toldOf(manga)].filter((words) => /our side/i.test(words));
  if (ownKey && blamed.length > 0) problems.push(`the person read of a fault of ours: ${[...new Set(blamed)].join(" | ")}`);

  const expected = story?.ends ?? "complete";
  if (manga.status !== expected || (expected === "complete" && manga.pages_accepted !== pages)) {
    const failed = manga.pages.filter((page) => page.status !== "accepted").map((page) => `page ${page.page_number}: ${page.error ?? page.status}`);
    problems.push(`the manga is ${manga.status}, with ${manga.pages_accepted} of ${pages} pages. ${manga.error ?? ""} ${failed.join("; ")}`);
  }
  const receipts = await api(`${address}/receipts`);
  writeFileSync(inFolder("receipts.json"), JSON.stringify({ exported_for: word, ...receipts }, null, 1));
  return { manga, stops };
}
