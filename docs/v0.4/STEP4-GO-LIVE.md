# Step 4 go-live: share links

This page is for the person who runs the live server. It takes step 4 of v0.4 live:

- **Share links.** A public manga gets a short address, `/m/...`. A private one can get a secret link, `/s/...`: who has it can read the manga, without
  an account, until its maker turns it off.
- **Preview pictures.** The API draws the picture that a chat app shows beside a link, at `/api/cards/...`.
- **The first-visit film.** Who opens the site for the first time in a browser, and is not signed in, sees 17 seconds of what it does, over the feed. It is a
  part of the screens: it needs nothing from the server and has no step of its own, only item 6 of step 6. **It shows only while everybody may make a manga**
  (`MAKING=open`, step 13 of [`STEP3-GO-LIVE.md`](STEP3-GO-LIVE.md), and `SIGNUP_MODE=open`, which is set since [`STEP2-GO-LIVE.md`](STEP2-GO-LIVE.md); without that line it
  is `owner`), for it ends with the button "Add a PDF". Until then nobody gets it, and nobody misses it:
  it comes at the first visit after the opening.

There is no switch for the links in the settings. They are open from the moment that step 5 is done.

**Step 3 must be live first**, all of [`STEP3-GO-LIVE.md`](STEP3-GO-LIVE.md). This page works in the same way: a **Do**, a **Check**, an **If not** and
an **Undo** in every step, the marks **LOOK**, **CAN'T BE UNDONE** and **NEEDS A YES** (the owner of the site must say yes first, on that day), "In
mongosh", and the words in <angle brackets>. They mean what they mean there, but for these:

| Word | What it is now |
|---|---|
| `<old release folder>` | The folder that runs now: the new one of step 3 |
| `<new release folder>` | One more folder, that does not exist yet |
| `<public id>`, `<private id>` | The 24 characters in the address of a public manga and of a private one of the owner's |
| `<MongoDB's settings file>` | What stands after `--config` in `systemctl cat mongod`, most often `/etc/mongod.conf` |

This page holds no value: no secret, no email address, no server address. **Never write a real secret link into it, a ticket or a command.**

What it takes from the server: up to 0.6 GB more memory while a picture is drawn (one more process of the API, one picture at a time, 10 seconds at most),
and up to 200 MB of disk in `<storage folder>/cache/cards`. The folder makes itself, and the oldest pictures go first. It may be emptied at any time.

**Before you begin:** `PRIVACY_UPDATED` in `frontend/lib/words.ts` of the new release must be today, as in step 3. And the API must run with
`-m app.serve`: "The API runs with the new command", in the Check of step 8 there. Without it the API's log would hold secret addresses.

Steps 1 and 2 fit the release that runs now as well. You can do them days before.

## Step 1: The log of MongoDB

MongoDB writes every command that takes longer than 0.1 seconds into its log, with what was looked for or written: a secret link, a name, an email address.
The Privacy page names no such log. So from now on it writes no slow command of this site. (Tried with MongoDB 8.2.)

**Do**

LOOK: does MongoDB run at another company (its address begins with `mongodb+srv`)? Then these lines may not be allowed, and the Privacy page is not true: it
says that no other service is part of the app. Tell the owner, and do not go on with step 5 before the page names that company.

LOOK: does `systemctl cat mongod` show nothing? Then MongoDB runs in a container on this server, and items 2 to 4 do not fit it: `logRotate`
answers `ok: 1` there, but the old lines stay, and Docker deletes none by age. Do item 1, then empty the log (**NEEDS A YES**; `<container>` is its name in
`docker ps`), and **do both again after each restart of the container**:

```sh
sudo truncate -s 0 "$(sudo docker inspect -f '{{.LogPath}}' <container>)"
```

(Not tried with Docker itself.) If it says `cannot open ''`, Docker keeps this log in another place: find that before you go on.

1. In mongosh, where `db.getName()` says `<DB_NAME>`: in another database it does nothing. It counts at once, and until MongoDB restarts:

   ```js
   db.setProfilingLevel(0, { filter: { millis: { $gte: 100 }, ns: { $not: { $regex: "^<DB_NAME>[.]" } } } })
   ```

   If its answer says another `was` than 0, or another `slowms` than 100, somebody has set that on purpose: ask them first.
2. The same for the time after a restart, but **not in the live file yet: with a mistake in it MongoDB does not start any more.** Make two copies:

   ```sh
   sudo cp <MongoDB's settings file> <backup folder>/mongod-before.conf
   sudo cp <MongoDB's settings file> <backup folder>/mongod-step4.conf
   ```

   Add these lines at the end of the second one. If a line `operationProfiling:` is there already, put only the `filter` line under it:

   ```yaml
   operationProfiling:
     filter: '{ millis: { $gte: 100 }, ns: { $not: { $regex: "^<DB_NAME>[.]" } } }'
   ```

3. Try the second copy with an empty MongoDB beside the live one:

   ```sh
   t=$(mktemp -d)
   sudo env MONGODB_CONFIG_OVERRIDE_NOFORK=1 mongod --config <backup folder>/mongod-step4.conf --dbpath "$t" --logpath "$t/log" --pidfilepath "$t/pid" --port 27999 --bind_ip 127.0.0.1
   sudo rm -rf "$t"
   ```

   With a good file it keeps running: end it with Ctrl-C after 10 seconds. With a bad one it ends at once and names the mistake. (If it ends without a word, port
   27999 is taken: use another.) Step 5 puts the good file in its place, right before the restart.
4. What the log holds from before stays in it. The Privacy page promises 14 days. `db.adminCommand({ logRotate: 1 })` puts it aside, as a file with the date in its
   name, beside the `path` that stands under `systemLog:` in the settings file. It can hold lines that are months old. Delete it, and older ones, today if you don't
   need them, in 14 days at the latest: write that into your calendar.
   **NEEDS A YES** if other programs use this MongoDB. (No such file: the server turns this log over by itself. Then see that it keeps 14 days at the most.)

**Check** In mongosh, `db.getName()` says `<DB_NAME>`, and `db.getProfilingStatus()` shows `filter` with that name in it. The slow commands of other
databases are still logged. (To look for a slow command of the site one day: the Undo, look, delete that log, and item 1 again.)

**Undo** `db.setProfilingLevel(0, { filter: "unset" })`. After step 5 also `mongod-before.conf` back in the place of the live file.

## Step 2: The proxy

`/s/...` and `/api/cards/s/...` hold something secret in the address. nginx writes each address into its access log, and into its error log when something
goes wrong. For these two it must write nothing. And one address may ask for 30 pictures in a minute.

**Do**

1. Keep a copy: `sudo cp <site file> <backup folder>/site-before-step4.conf`
2. Above the `server { }` block, beside the other `limit_req_zone` lines:

   ```nginx
   limit_req_zone $binary_remote_addr zone=cards:10m rate=30r/m;
   ```

3. In the `server { }` block, before the `/api/` block:

   ```nginx
   location ^~ /s/ {
       access_log off;
       error_log /dev/null crit;
       # then all lines of the block `location /`, its proxy_pass too
   }
   location ^~ /api/cards/ {
       access_log off;
       error_log /dev/null crit;
       limit_req zone=cards burst=20 nodelay;
       limit_req_status 429;
       proxy_pass http://<upstream>/cards/;     # with /cards/ at the end
       # then the other proxy lines (headers, timeouts) of the `/api/` block
   }
   ```

   In the first block nothing may stand after the port in `proxy_pass`, not even a `/`: `/s/feed` would then open the feed.
4. LOOK: other `server { }` blocks for the same site, such as the one of port 80 that sends people on to `https`. They log the address too. Write
   `access_log off;` into each of them.
5. LOOK: does something stand in front of nginx (a CDN)? It has a log of its own. Turn it off there for `/s/` and `/api/cards/`.
6. The API gets a secret link in the header `X-Share-Link`. nginx passes it on by itself. This should print nothing:

   ```sh
   sudo nginx -T 2>/dev/null | grep -niE "http_x_share_link|proxy_pass_request_headers|referrer-policy"
   ```

   - `$http_x_share_link` in a `log_format`: take it out there. `proxy_pass_request_headers off`: take the line out.
   - `add_header Referrer-Policy ...`: a browser would take this one in the place of ours, tell the address of a `/s/` page to each file that the page loads, and **the
     link would get into the log**. Write `add_header Referrer-Policy no-referrer always;` into the `/s/` block, and take out another one that came with the lines of
     `location /`. One such line switches off all `add_header` lines from outside the block: copy the others into it as well.
7. `sudo nginx -t`, and only if it says `test is successful`: `sudo systemctl reload nginx`

**Check** This names the logs that nginx writes. Without `off` and `/dev/null` they are `<nginx's logs>` from here on:

```sh
{ sudo nginx -T; sudo nginx -V; } 2>&1 | grep -oE '((access|error)_log +|(http|error)-log-path=)[^ ;]+' | sort -u
```

Write only the paths, with a space between them, such as `/var/log/nginx/access.log /var/log/nginx/error.log`. A path from a line that is commented out can be
in the list too: leave out a file that does not exist.

Then from your own computer, with addresses that nothing has. `<word>` is made up, of letters and digits, and **another one at each check**. The first address must
be logged, the others must not. Each is asked for twice, the second time with a request that is too large, for the error log:

```sh
w=<word>
for a in /$w-0 /s/$w-1 //s/$w-2 /s//$w-3 /api/cards/s/$w-4.png //api//cards/s/$w-5.png; do
  curl -m 20 -s -o /dev/null -w '%{http_code} ' "https://<the live site>$a"
  curl -m 20 -s -o /dev/null -w '%{http_code} ' --http1.1 -X POST -H 'Content-Length: 999999999999' "https://<the live site>$a"
done
curl -m 20 -s -o /dev/null -w '%{http_code}\n' "http://<the live site>/s/$w-6"
```

On the server:

```sh
sudo grep -HoE '<word>-[0-9]' <nginx's logs> | sort -u
```

It is good if `<word>-0` stands there for the access log **and** for the error log of the site, and no other number at all.

And the command of item 6 once more: in the `/s/` block stands no `Referrer-Policy` but `no-referrer`. (Do not look with `curl` at an address that nothing has: nginx
can leave the wrong line out of a `404`, and put it into the real pages.)

**If not**

- `<word>-0` is missing for one of the two: nothing was tested there. `000` at **all** curl lines: nothing reached the server, look at the address. Else the site
  writes into another file, or a CDN refused the large request itself. Only when the site's `error_log` line ends in `crit` or higher it holds no such lines:
  then go on without it.
- 1 to 5: the blocks are in another `server { }` block than the live one. 6: item 4.

**Undo** `sudo cp <backup folder>/site-before-step4.conf <site file>`, then item 7. Not while step 4 is live.

Good to know: the API's own log has a line for each request under `/cards/s/`, with its time and status, and with `(hidden)` in the place of the secret part.

nginx still logs the whole address of a request that it refuses before it looks at any `location`: one with more than 8 KB of cookies (`400`), or one of a
broken program (`414`, `505`). Nothing needs doing: our own cookie is small, and the log is gone after 14 days. Who finds a link there all the same asks its
maker to turn it off and make a new one.

## Step 3: Make the new release ready

**Do**

1. A backup of last night is there: `sudo find <nightly backups> -type f -mtime -1` prints it. That is enough: the new release changes no row when it starts.
   From step 5 on, a backup holds the secret links too. So nobody but you may read that folder.
2. Do item 1 of step 6 in `STEP3-GO-LIVE.md`, all four parts, with the `<new release folder>` of this page. **The Python packages go into a new environment in
   the new folder.** There is a new one, `resvg-py`, that draws the pictures.
3. LOOK: does `free -h` show 3.6 GB or more under `available`, while nobody draws? That is what own keys need, and 0.6 GB for a picture. With less, write
   `RELAY_MAX_CONCURRENCY=1` into the files of the runner and the worker: then 2 GB are enough. With less than that, begin with "Pictures off, links stay", below.
4. LOOK: is `MemoryMax` of the API a number (`systemctl show <api service> -p MemoryMax`)? With `sudo systemctl edit <api service>`, write `MemoryMax=` and that number
   plus 629145600 under `[Service]`, in the place of the line of step 3.

**Check** This draws one picture with the new environment. It prints a number above 10000:

```sh
cd <new backend folder> && <new python> -c 'from app.card_child import draw; print(len(draw("<svg xmlns=\"http://www.w3.org/2000/svg\"/>", "A", "B", "c", None, 1, "green")))'
```

**If not** `No module named 'resvg_py'`: the packages went into another environment. Without this package the site runs, and only the pictures fail.

**Undo** Delete the `<new release folder>`.

## Step 4: Two settings for the screens

The preview tags of a link are written on the server, by what runs the screens. It needs two addresses.

**Do** `sudo systemctl edit <screens service>`, and add these under the lines that are there. Restart nothing yet.

```ini
Environment=API_INTERNAL_URL=http://127.0.0.1:<port of the API>
Environment=WEB_ORIGIN=https://<the live site>
```

LOOK: if pm2 or another program runs the screens, the two go to where it keeps its settings.

| Without it | What happens |
|---|---|
| `API_INTERNAL_URL` | The links open, but every chat shows only "PanelSummary", with no title and no picture. (With screens that were built with the full address of the API, the server asks through nginx instead.) |
| `WEB_ORIGIN` | The address of the picture is made from the `Host` that nginx sends. If that is an inner address, no chat app finds the picture. |

**Check** `systemctl show <screens service> -p Environment` shows both.

**Undo** Take the two lines out. The release that runs now does not know them.

## Step 5: Deploy

**NEEDS A YES.** From here on people can give a private manga to others with a link.

**Do** The site is away from item 2 to item 5, for about 5 minutes.

1. Before anything is stopped:
   - This shows only the new lines of step 1. If it shows more, do items 2 and 3 of step 1 again: `sudo diff <MongoDB's settings file> <backup folder>/mongod-step4.conf`
   - In mongosh, `db.generation_jobs.countDocuments({ status: { $in: ["queued", "running"] } })` says `0`. If not, wait.
2. Stop the runner, then the API.
3. MongoDB. (If it runs at another company, skip this item, and the first line of item 1. In a container: skip that line and the two commands here, and do only the
   Check.)

   ```sh
   sudo cp <backup folder>/mongod-step4.conf <MongoDB's settings file> && sudo systemctl restart mongod
   ```

   - It does not start: `sudo cp <backup folder>/mongod-before.conf <MongoDB's settings file>`, and start it.
   - Other programs use this MongoDB: do these two on a day that suits them.

   **Then, in every case, the Check of step 1.** If it shows no `filter`, do item 1 of step 1 again. **Do not go on before it is there.** As long as the live file has no
   `filter`, that item must be done again after each restart of MongoDB.
4. In all four services, put the `<new release folder>` in the place of the old one, in each `WorkingDirectory=` and `ExecStart=` that step 3 wrote
   (`sudo systemctl edit`), or set the link to it. The commands stay the same. Look with the `systemctl show` line of step 8, item 3, in `STEP3-GO-LIVE.md`.
5. Restart the worker, start the API and wait until `/api/health` says ok (the first time it builds two small indexes). Start the runner, restart the screens.

**Check** `/api/health` says ok, `/feed` answers 200, and all four services run in the new folder (the loop of step 8 in `STEP3-GO-LIVE.md`).

**If not** As in step 8 of `STEP3-GO-LIVE.md`. Still down after 15 minutes: "Going back to step 3", below.

**Undo** "Going back to step 3", below.

## Step 6: Look at it

**Do and check**, from your own computer:

1. **What a chat app sees**, without a script and a cookie, and how long the server draws:

   ```sh
   curl -s https://<the live site>/m/<public id> | grep -oE '<meta property="og:(title|image)"[^>]*>'
   for n in 1 2 3 4 5; do
     curl -s -o /dev/null -w '%{http_code} %{content_type} %{time_total}\n' https://<the live site>/api/cards/m/<public id>/$n.png
   done
   ```

   Two lines, with the title of the manga and an address that begins with `https://<the live site>/api/cards/`. Then five times `200 image/png` and the seconds.
   **Under 4 is good.** (A Mac with nothing else to do takes 0.3 to 1.)
   - No tags, or a wrong address: step 4. `500`: the package of step 3 is missing. `404` or `422`: that page is not there, or can't be drawn. Look at another.
   - 4 or more, or `503`: the server is slow, or had much to do. (`503` means more than 10 seconds, now or a short time ago. Such a page is tried again after
     5 minutes, and later each time that it is too slow again.) Do it once more in 5 minutes, while nobody draws, with the numbers of other pages: a picture that
     was drawn is kept, and comes at once. If it stays so: "Pictures off, links stay", below.
2. **A private manga is as one that does not exist.**

   ```sh
   for id in <private id> ffffffffffffffffffffffff <public id>; do
     curl -si https://<the live site>/m/$id | sed -E "s/$id/ID/g; s#[A-Za-z0-9+/]{22}==#NONCE#g" | grep -vi '^date:' | cksum
   done
   ```

   The first two lines are the same, the third is another. If the first two are not: look at the two answers. A header with a number that is new each time (of a
   CDN) does no harm. If anything else differs, **go back to step 3** and tell the person who knows the code.
3. **A secret link, by hand.** On the page of a private manga of their own the owner presses "Share", "Make a secret link" and "Copy link", and sends the link to
   themselves in a chat. (It ends in `?part=...`, like every shared address. That is right: it names the part that was shared.) The chat shows page 1 with the
   title. In a private window the link opens the manga, and its pages turn.

   What does its page tell a browser? The next line waits for the link: paste it (nothing shows) and press Enter. So it stands in no command and no history.

   ```sh
   read -rs link; printf 'url = "%s"\n' "$link" | curl -sI -K - | grep -iE '^HTTP|referrer-policy|x-robots-tag|cache-control'; unset link
   ```

   `200`, `referrer-policy: no-referrer`, `x-robots-tag: noindex` and `cache-control: no-store`. A second line `referrer-policy` that says anything else: item 6
   of step 2, at once.

   The owner presses "Turn off this link" and "Turn it off": at the next page the private window says "This manga is not here." Then, on the server:

   ```sh
   sudo journalctl -u <api service> --since "1 hour ago" | grep /cards/s/
   sudo grep -lE '/s/[A-Za-z0-9_-]{43}' <nginx's logs>
   sudo journalctl -u <screens service> --since "1 hour ago" | grep -cE '/s/[A-Za-z0-9_-]{43}'
   ```

   The first prints at least one line, and each address ends in `(hidden)`. If one does not: the API was not started with `-m app.serve` (top of this page).
   The second prints nothing. If it names a file, a real link was logged: step 2.
   The third says `0`. If not, the screens wrote a link into their log when a request broke: tell the person who knows the code.
   In all three cases "End all secret links at once", below.
4. **The limit.** About 20 times `404`, and about 10 times `429`:

   ```sh
   for i in $(seq 30); do curl -s -o /dev/null -w '%{http_code}\n' https://<the live site>/api/cards/m/ffffffffffffffffffffffff.png; done | sort | uniq -c
   ```

5. The check of step 2 once more, with a new `<word>`.
6. **The film**, on a phone and on a computer. **While making is closed (`MAKING=owner`) there is none:** a new private window shows plain paper for a moment and then the feed,
   and Settings there has no "Watch the intro". That is right. Only the owner, signed in, can see it already: Settings, About, "Watch the intro". Come back to this item when
   making is open to everybody. Then open `https://<the live site>/` in a **new private window**, touch nothing, and look:

   - Paper lies over the page for a moment, then come five scenes: "You drop in a book.", "The AI reads the story.", "Then it draws, panel by panel.", "You read it
     as manga." and "YOUR TURN!". The first four take 17 seconds, the last one stays. On a computer they are five panels of one page, on a phone each has the
     whole screen. Hold the phone upright, then once on its side.
   - "Close" shows the feed, with a manga that can be moved on. Open `https://<the live site>/` once more in the same window: no film.
   - On the phone, with another new private window: go to another app in the third scene, wait a minute and come back. It is still the third scene.
   - `https://<the live site>/m/<public id>` in one more new private window: the manga at once, and no film. Nor for the owner, who is signed in.

   **To see it again**, also when signed in: Settings, About, "Watch the intro". Or a new private window. (All private windows that are open at one time count as one
   browser: close them all first.)
   - No film, only the feed, and Settings in the same window has no "Watch the intro": making or sign-up is closed. Open
     `https://<the live site>/api/auth/me` in that window: it has to say `"signup":"open"`, `"google":true` and `"making":"open"`.
   - The last scene has no "Read the example first": the sample is not installed on this site, or its owner has hidden it. Nothing is broken.
   - No film, only the feed: somebody pressed something while the page was still loading, a file took more than 4 seconds, or this browser keeps nothing for
     any site (it would get the film at every visit, so it gets none). Try once more in a new private window. Still none: Settings, About, "Watch the intro"
     says whether the film itself can be loaded.
   - Something is wrong with it: "The film off", below. The site does not need it.

**Undo** Nothing to undo.

---

# The film off

There is no switch for it on the server. It is one line of code: take `<IntroGate />` out of `frontend/app/(app)/feed/page.tsx` in the `<new release folder>`, build the
screens again as in step 3, and restart them. Nobody gets the film by itself any more. (Settings, About, "Watch the intro" still shows it to who asks for it: that is
`<WatchIntro />` in `frontend/components/settings/SettingsScreen.tsx`.) Browsers that have seen it keep their note, and get no second film when the line comes back.

**That holds for this release folder only.** The next release is made from the repository, where the line still is, and brings the film back. So tell the person who knows the
code on the same day: the line has to go there too, by a pull request, before the next release. (Closing making takes the film away as well, but closes much more.)

# Pictures off, links stay

For when drawing is too much for the server. The links go on, and a chat shows the title without a picture. In the `<site file>`, as the first line of the block
`location ^~ /api/cards/`:

```nginx
    return 404;     # pictures off
```

Then `sudo nginx -t`, and only if it says `test is successful`: `sudo systemctl reload nginx`

**Check** `https://<the live site>/api/cards/m/<public id>.png` answers 404, and `https://<the live site>/m/<public id>` answers 200.

As long as they are off, step 6 shows `404` for every picture, the first search of its item 3 finds nothing, and its item 4 says 30 times `404` and no `429`:
nginx answers before it counts. That is no mistake in step 2.

**On again** Take the line out, test and reload in the same way. So that the pages that were too slow are tried at once: `sudo rm -rf "<storage folder>/cache/cards"`

# End all secret links at once

For when links may have got out: somebody finds one in a log, or in a place where none may be. **CAN'T BE UNDONE**, and it **NEEDS A YES**: every secret link that
people have sent is dead. Nobody is told. Their makers can make new ones, with other addresses. In mongosh:

```js
db.library_books.updateMany({ share_link: { $ne: null } }, { $set: { share_link: null, share_card: null } })
db.library_books.countDocuments({ $or: [{ share_link: { $ne: null } }, { share_card: { $ne: null } }] })
```

The last line must say `0`. It counts at once, no restart is needed: who is reading with a link sees "This manga is not here." at the next page. No manga is
changed, and the public addresses `/m/...` go on. A chat app keeps the pictures that it has taken, and nobody can take those back.

It does not keep people from making new links. Only going back does that.

**After a backup of the database was restored, do this too, before the API starts.** The backup brings back links that people have turned off since.

# Going back to step 3

1. Stop the runner, then the API.
2. **End all secret links**: the two lines above. **This is a fixed part of going back.** The release of step 3 does not know the links. Who presses "Keep private"
   there believes that the manga is closed, but its link stays in the database, and would open it again on the day that step 4 comes back. (Tried: it does.)
   So every secret link that people have sent is dead for good, as above. In step 3 none would open anything anyway.
3. Empty the folder of the pictures: `sudo rm -rf "<storage folder>/cache/cards"`. The release of step 3 does not know it, and would leave the pictures of a book there
   when its person removes it.
4. Point all four services back at the `<old release folder>`, as in step 5, item 4. It is still whole, with its own packages and screens. Restart the worker, start the API,
   then the runner, and restart the screens.
5. **Check:** `/api/health` says ok, `/feed` answers 200, and `https://<the live site>/m/<public id>` answers 404. The count of item 2 says `0`.

The settings, the proxy and MongoDB's setting may stay. The database stays as it is: there is nothing to restore. The public links that people have sent
answer 404 as long as step 3 runs, and open again when step 4 comes back.

**To go forward again**, do item 2 once more right before the API of step 4 starts (step 5, item 5). Its count must say `0`.
