/**
 * What can go wrong while a manga is drawn on a person's own key (`--story`). The key must be nowhere on our side all the same.
 * A member draws it, with own keys open to all.
 *
 * A story has `trouble` for the fake provider (fake-provider.mjs), and `play`, which happens when a call is held. It may
 * have `stops`, the code and the words of each stop on the way, `ends`, how the manga is at the end, and `check`, which answers
 * what is wrong afterwards.
 */
import { framesOf, once, refusal } from "./fake-provider.mjs";
import { hold, until } from "./processes.mjs";

const EVENT_STREAM = { "content-type": "text/event-stream" };
const thinking = (text) => ["content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: text } }];
/** These texts, each in a frame of its own, at the beginning of the model's thinking. */
const thinks = (...texts) => ({ frames }) => ({ frames: [...frames.slice(0, 2), ...texts.map(thinking), ...frames.slice(2)] });
/** Something written into the data of each frame that has it. */
const inFrames = (change) => ({ frames }) => ({ frames: frames.map(([event, data]) => [event, change(structuredClone(data)) ?? data]) });
const inHeaders = (key) => ({ "x-request-id": key, "x-api-key": key, authorization: `Bearer ${key}`, "www-authenticate": `Bearer realm="${key}"`, "set-cookie": `key=${key}`, "retry-after": key });

/** The saved page with one more text in it, which the worker keeps when the tab lets it through. */
export const inThePage = (next, text) => ({ ...next, answer: { ...next.answer, purpose: `${next.answer.purpose} ${text}` } });
/** Each letter as \u005cu0061. Our side reads a tool's arguments twice: the first time that makes \u0061 of it, and the second time an a. */
const escapedTwice = (key) => [...key].map((letter) => `\\u005cu${letter.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
/** Our worker drops a frame of this kind, and joins the ones before and after it. */
const DROPPED = ["content_block_delta", { index: 1, delta: { type: "summary_delta", partial_json: "and more" } }];

/** The ways in which a provider can send a key back in its answer: a name, and how the good answer changes. */
const echoes = (key) => [
  ["one word of the thinking", thinks(`Your key is ${key}.`)],
  ["two frames", thinks(key.slice(0, 20), key.slice(20))],
  ["a letter in each frame", thinks(...key)],
  ["base64", thinks(Buffer.from(`Bearer ${key}`).toString("base64"))],
  ["hex", thinks(Buffer.from(key).toString("hex"))],
  ["the arguments of a tool", ({ frames }, { body, next, bytes }) => ({ frames: framesOf(body, { ...next, answer: { note: key, ...next.answer } }, bytes) })],
  ["the arguments of a tool, each letter escaped twice", (good, { body, next, bytes }) => ({ frames: framesOf(body, { ...inThePage(next, "THE-KEY"), rewrite: (text) => text.replace("THE-KEY", escapedTwice(key)) }, bytes) })],
  ["the arguments of a tool, with frames between the pieces that our worker drops", (good, { body, next, bytes }) => ({ frames: framesOf(body, inThePage(next, key), bytes, 5).flatMap((frame) => (frame[1].delta?.partial_json ? [frame, DROPPED] : [frame])) })],
  ["the id of a block", inFrames((data) => data.content_block?.id && { ...data, content_block: { ...data.content_block, id: `toolu_${key}` } })],
  ["the name of a tool", inFrames((data) => data.content_block?.name && { ...data, content_block: { ...data.content_block, name: key } })],
  ["the name of a usage field", inFrames((data) => data.message && { ...data, message: { ...data.message, usage: { ...data.message.usage, [key]: 1 } } })],
  ["the name of the model", inFrames((data) => data.message && { ...data, message: { ...data.message, model: key } })],
  ["an error inside the stream", ({ frames }) => ({ frames: [...frames.slice(0, 20), ["error", { error: { type: "api_error", message: `the key ${key} failed` } }]] })],
  ["the type of an error", () => refusal(500, key, `the key ${key} failed`)],
  ["a page of HTML, its headers and its reason", () => ({ status: 502, reason: `Bad key ${key}`, headers: { ...inHeaders(key), "content-type": `text/html; key=${key}` }, content: `<h1>${key}</h1>` })],
  ["JSON in the place of a stream", () => ({ ...refusal(200, "api_error", key), headers: { "content-type": "application/json", ...inHeaders(key) } })],
  // With these the answer is good: the tab must leave them out.
  ["the headers", () => ({ headers: { ...EVENT_STREAM, ...inHeaders(key) } })],
  ["comments, unknown events and other fields", ({ frames }) => ({ frames: [`: ${key}\n\n`, `event: ${key}\ndata: {"key":"${key}"}\n\n`, `id: ${key}\nretry: ${key}\nevent: ping\ndata: {"type":"ping","key":"${key}"}\n\n`, ...frames] })],
  ["a frame after the end", ({ frames }) => ({ frames: [...frames, thinking(key)] })],
];

/** The held call must end at the provider too: nobody pays for an answer that nobody waits for. */
const untilItIsOver = (provider) => until("the end of the held call at the provider", 60, () => provider.held.over);

/** The provider holds back the first answer for this page. */
const holdsBack = (goal) => once(goal, () => ({ held: true }));

/** The person presses Stop while the provider holds back an answer for this page. So a run can also end before all pages are drawn. */
export function stopAt(goal, trouble) {
  const hold = holdsBack(goal);
  return {
    trouble: (call) => hold(call) ?? trouble?.(call),
    async play({ provider, pressStop }) {
      await pressStop();
      await untilItIsOver(provider);
    },
    ends: "cancelled",
  };
}

export const STORIES = {
  /** In the first three answers, so that the run stops. Then in the answer to each new question: when it is asked again, all is well. */
  echoes(key) {
    const waiting = echoes(key);
    const asked = new Set();
    let calls = 0;
    const echo = (call) => {
      const again = asked.has(call.asked);
      asked.add(call.asked);
      return (calls += 1) <= 3 || !again ? waiting.shift()?.[1] : undefined;
    };
    return {
      what: "the provider sends the key back",
      ...stopAt("page 10", echo),
      stops: [["OWN_KEY_UNAVAILABLE", "MiniMax did not answer."]],
      check: () => waiting.length > 0 && `not sent back in: ${waiting.map(([name]) => name).join(", ")}`,
    };
  },
  /** Also after a page is drawn. One page at a time, so that they come in this order. */
  refusals(key) {
    const limit = () => ({ ...refusal(429, "rate_limit_error", `rate limit reached for ${key}`), headers: { "content-type": "application/json", ...inHeaders(key) } });
    const waiting = {
      understanding: [() => refusal(401, "authentication_error", `login fail: ${key} is not a valid key`)],
      plan: [() => refusal(402, "billing_error", `insufficient balance on ${key}`)],
      "page 3": [limit, limit, limit],
      "page 4": [() => refusal(401, "authentication_error", `invalid api key ${key}`)],
    };
    return {
      what: "the provider refuses calls, and says the key each time",
      ...stopAt("page 5", ({ goal }) => waiting[goal]?.shift()),
      pagesAtOnce: 1,
      stops: [
        ["OWN_KEY_WRONG", "MiniMax said your key is wrong."],
        ["OWN_KEY_NO_CREDIT", "Your MiniMax account has no credit left. Add credit at MiniMax, then keep drawing."],
        ["OWN_KEY_LIMIT", "Your MiniMax key reached its limit. The pages drawn so far stay. Try again later."],
        ["OWN_KEY_WRONG", "MiniMax said your key is wrong. The pages drawn so far stay."],
      ],
    };
  },
  away: () => ({
    what: "the tab is closed in the middle of a page, and opened again when the run has paused",
    trouble: holdsBack("page 3"),
    async play({ provider, tab }) {
      await tab.close();
      await untilItIsOver(provider);
    },
    stops: [["OWN_KEY_AWAY", "Paused while you were away."]],
  }),
  /** The runner is held meanwhile, as if it were dead. So it is the server alone that lets no call through after Stop. */
  stop() {
    const { play, ...rest } = stopAt("page 3");
    return {
      what: "the person presses Stop in the middle of a page, and the runner does not notice",
      ...rest,
      play: ({ askAsTheWorker, pressStop, ...run }) =>
        hold("runner", async () => {
          const stopAndAsk = async () => {
            await pressStop();
            const status = await askAsTheWorker();
            if (status !== 404) throw new Error(`after Stop the server answered a call of the worker with ${status}, not 404`);
          };
          await play({ ...run, pressStop: stopAndAsk });
        }),
    };
  },
};
