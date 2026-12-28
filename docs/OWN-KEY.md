# Your own model key

A person can draw a manga with a MiniMax key of their own, where the site allows it. They add the key in Settings,
"Model and key", and choose "My own key" under "Draw with". The key is kept in that browser (IndexedDB) and never comes
to the server. The worker does its work as always, but each call to the model goes a longer way: from the worker to the
API, from there over a WebSocket to the person's open tab, and from the tab to MiniMax, with the key. The answer comes
back the same way. MiniMax bills the person, and the site's key is not used. When the tab is closed the drawing pauses,
and "Keep drawing" goes on with it.

| Setting | Read by | What it is |
|---|---|---|
| `OWN_KEY` | API and job runner, the same value | Who may draw with a key of their own: `off` (the default: nobody), `owner` (the owner of the site) or `open` (every signed-in person; to start a new manga they must also be allowed to make one, see `MAKING`). |
| `OWN_KEY_STARTS_PER_DAY` | API | How often a person may start or go on with a manga on their own key in one day, in UTC. 10 unless you set it. The owner of the site is not counted. |
| `RELAY_URL` | agent worker | Where the worker sends these calls: the API's own address on the same machine, for example `http://127.0.0.1:8000/internal/relay`. Without it the worker takes no such work. |
| `RELAY_MAX_CONCURRENCY` | agent worker and job runner, the same value | How many of these goals run at once. 4 unless you set it, beside the 4 of `AGENT_MAX_CONCURRENCY`. Each is a process of its own and takes about 0.5 to 0.6 GB of memory. The runner shares the places out: two manga that are drawn at once get them in turn. |

To try it: `OWN_KEY=open ./start.sh`, which sets the rest. A server of your own must start the API with
`python -m app.serve`, as one process, because the open tabs are in its memory. Started in another way the site works, but
own keys stay closed and the log says so. What nginx needs is in [`docs/v0.4/STEP3-GO-LIVE.md`](v0.4/STEP3-GO-LIVE.md).

## Check it yourself

You do not have to believe the sentence "never comes to the server".

**In your browser.** Open the developer tools, go to the Network tab, and only then add your key and press "Test key".
There is one request to `api.minimax.io` with the key in its `Authorization` header (and the browser's own question before
it, a "preflight", without it). Now filter the list by the site's own address, and search these requests for a piece from
the middle of the key: their addresses, headers and bodies. Do the same while a manga draws, also in the messages of the
socket `relay`. You find what each step sends and gets, and no key.

**In the code.** The field in Settings (`frontend/components/settings/OwnKeyForm.tsx`) hands the key to four files, `keyStore.ts`,
`pairs.ts`, `relayTab.ts` and `testKey.ts` in [`frontend/lib/ownKey/`](../frontend/lib/ownKey), which keep it and use it. It goes into a
request in one place, the function `ask` in `relayTab.ts`, and the only address there is MiniMax's. Tests hold that, and that nothing on the site wraps `fetch` or installs a service
worker, which could see that request (`frontend/lib/ownKey/source.test.ts`, `frontend/lib/csp.test.ts`).

**With the proof.** A program draws mangas with the real API, job runner and worker, a made-up key and a fake provider. It
searches what the servers received, logged and stored for the key: whole, in pieces, and written in other ways. It runs in
CI too. You need no key for it:

```sh
node scripts/own-key-proof/run.mjs --mode both                  # one manga on the site's key, one on a person's, compared
node scripts/own-key-proof/run.mjs --mode own-key --story all   # a provider that sends the key back, a closed tab, Stop
node scripts/own-key-proof/run.mjs --mode own-key --plant all   # six faults put in on purpose: each must be found
```

[`scripts/own-key-proof/README.md`](../scripts/own-key-proof/README.md) says what is searched, and under "What it cannot find"
what is not.

**What none of this can show.** Whoever serves a web page can change its code. This shows what the code in this repository
does. If you do not want to trust the site, run your own copy. A browser extension that may read pages can read a page, and
with it the key that you type into it. To end a key for certain, delete it at MiniMax.
