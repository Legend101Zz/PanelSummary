# Step 3 go-live: members make manga

This page is for the person who runs the live server. It takes step 3 of v0.4 live, all of it together:

- **Free pages.** Every signed-in person can add books and gets free pages, paid by the site.
- **The feed.** People read the public manga there, save them and report them.
- **Own keys.** A person can draw with a MiniMax key of their own. The key stays in their browser, and MiniMax bills them.

Follow it from top to bottom. Every step has a **Do**, a **Check**, an **If not** and an **Undo**. Do one step, check it, then
go on. If a Check fails and "If not" does not help, stop there. Until step 11 nobody but the owner can make manga, as before.

Three marks:

- **LOOK**: this page cannot know how the live server is set up. It says what to look for.
- **CAN'T BE UNDONE**: read the step twice.
- **NEEDS A YES**: the owner of the site must say yes first, on that day. Steps 11, 12 and 13 have this mark. They spend money.

Step 2 must be live first ([`STEP2-GO-LIVE.md`](STEP2-GO-LIVE.md)). This page holds no value: no secret, no email address, no
server address.

## The words in <angle brackets>

Find these before you start and write them down for yourself. Not in this file.

| Word | What it is | How to find it |
|---|---|---|
| `<api service>`, `<runner service>`, `<worker service>` | The three background services: the API, the job runner, the agent worker | `systemctl list-units --type=service` |
| `<env file>` | The settings file of a service. **The API and the runner may have two different files.** | `systemctl cat <api service>`, then the same for the runner: the line `EnvironmentFile=` |
| `<screens service>` | What runs the screens (`next start`) | the same list. LOOK: it can be another program, such as pm2 |
| `<service user>`, `<service python>` | As in step 2 | the lines `User=` and `ExecStart=` in the same output |
| `<old release folder>` | The folder with the code that runs now | the line `WorkingDirectory=` of the API names its folder `backend` |
| `<new release folder>` | A folder that does not exist yet, beside the old one | you make it in step 6, item 1 |
| `<new backend folder>` | The folder `backend` in it | |
| `<new python>` | `<new backend folder>/.venv/bin/python` | step 6, item 1 makes it |
| `<storage folder>` | The value of `STORAGE_DIR`. It holds `pdfs` and `cache` | in the `<env file>`. If it is not there: the folder `storage` beside the `backend` that runs now |
| `<backup folder>` | A new folder on a disk with room, that only you can read (`chmod 700`) | you make it |
| `<nightly backups>` | The folder that the nightly backups go to | the script that makes them: `systemctl list-timers`, or `sudo crontab -l` |
| `<upstream>` | The API's address in the proxy, as in step 2 | the site file of nginx |
| `<port of the API>` | The API's own port on the server | the number at the end of `<upstream>`, and after `--port` in the `ExecStart=` line of the API |

LOOK: if the services run in containers and not under systemd, the commands with `systemctl` do not fit. The things to check
are the same. One thing is not: for own keys the agent worker must reach the API at `127.0.0.1`. In a container of its own it
does not, and own keys stay closed. Everything else works. Tell the person who knows the code.

**The command.** Three steps run a small program of the new release. It is always this, with one word at the end (in step 9, item 4, more can follow it):

```sh
sudo systemd-run --pipe --wait --collect \
  -p EnvironmentFile=<env file> -p User=<service user> -p WorkingDirectory=<new backend folder> \
  <new python> -m app.migrate <one word>
```

Use the API's `<env file>`. Without it, the program may read another database.

**In mongosh** means: a mongosh window on the live database, opened the way you did it for step 2. First type `db.getName()`: it must
answer with the service's `DB_NAME`. Any other name is the wrong database.

## The settings

All but `RELAY_URL` have a default in the code. Write `MAKING`, `FREE_DAILY_USD`, `OWN_KEY` and `RELAY_MAX_CONCURRENCY` into the files
of the API and the runner, `RELAY_URL` and `RELAY_MAX_CONCURRENCY` into the one of the worker (step 7), and another one only if you
want another number. A setting is read once, when a service starts. After a change, restart the services in the third column.

| Setting | Default | Who reads it | What it does |
|---|---|---|---|
| `MAKING` | `owner` | **API and runner** | `owner`: only the owner adds books and draws. `open`: every signed-in person. No other word and no capital letter: the service would not start. |
| `FREE_DAILY_USD` | `10` | **API and runner** | What all free manga together may cost in one day (UTC). `0` stops free drawing. |
| `FREE_PAGES_PER_ACCOUNT` | `10` | **API and runner** | Free pages of one account, for life. |
| `FREE_RUNS_PER_DAY` | `1` | API | Free manga that a person may start in a day. **Leave it at 1**: the sentence on the screen says "one". To stop free drawing use `FREE_DAILY_USD=0`. |
| `FREE_GOES_ON_PER_DAY` | `5` | API | How often a person may go on with a stopped manga, or have a page drawn again, in a day. |
| `UPLOADS_PER_DAY` | `5` | API | Books that a person may add in a day. The owner has no limit. |
| `MIN_FREE_DISK_GB` | `5` | API | With less free disk than this, uploads are refused. Page pictures of books are no longer saved below twice this number. |
| `AGENT_MAX_CONCURRENCY` | `4` | **agent worker only** | How many calls run at once **on the site's key**, for everybody together. **Leave it at 4**: the numbers in "What a day can cost" count on it. |
| `OWN_KEY` | `off` | **API and runner** | Who may draw with a model key of their own. `off`: nobody. `owner`: the owner of the site. `open`: every signed-in person, as long as `MAKING` is `open` too. |
| `OWN_KEY_STARTS_PER_DAY` | `10` | API | How often a person may start or go on with a manga on their own key in a day. The owner has no limit. |
| `RELAY_URL` | none | **agent worker only** | Where the worker sends the calls for a person's own key: the API's own address on this server, **never through nginx**. Without it the worker takes no such work. |
| `RELAY_MAX_CONCURRENCY` | `4` | **runner and agent worker** | How many of these calls run at once, beside the 4 above. Each needs memory (step 1). **Begin with 2.** |

**`MAKING`, `FREE_DAILY_USD`, `FREE_PAGES_PER_ACCOUNT` and `OWN_KEY` must be the same in the API and in the runner.** If only the
API is open, people start manga that nobody draws. If only the runner is open, it goes on spending while the site says "closed".

**`RELAY_MAX_CONCURRENCY` must be the same in the runner and in the worker.** The runner shares the places out in turn when two manga on own
keys are drawn at once. With a higher number in the runner, one of the two could get none and stop after half an hour. With a lower one, places stay empty.

The runner has fixed places: 2 for the owner's manga, 2 for reading PDFs, 2 for manga on a person's own key, 1 for free manga. A
free manga starts only when the owner has none waiting or at work. The places are counted in one runner, so run **one** runner.

## What a day can cost

| Case | One day | How it is counted |
|---|---|---|
| Nobody makes anything | $0 | |
| The day is used up, as expected | about $10.40 | $10, and up to 4 pages that were already being drawn |
| The worst case | about $13.30 | $10, and 4 pages that each reach their own limit of $0.80 |

- **Manga on a person's own key are not in it.** MiniMax bills the person. They use no call of the site's key, whatever is set.
- The site counts at the prices of MiniMax-M3. The model that draws, MiniMax-M3.1 Flash, costs half of that or less (MiniMax's price list, 24
  December 2026). So the day should end at about half of the money that this page and `/api/status` say. MiniMax's bill decides.
  Set a limit there too, if MiniMax offers one.
- Used up every day, that is about $310 in a month, and $400 in the worst case.
- The owner's own manga are not in it: they have no limit.
- One free manga of 10 pages costs about $0.30 to $0.70. So $10 is 13 or more free manga a day.
- With another `FREE_DAILY_USD`, put that number in the place of the $10.
- A restart of the runner (each deploy, each change of a setting) cuts off the calls that are at work for a free manga: up to 4 pages,
  or the reading of the book or its plan. They are paid for, and made again. The day's sum counts them too, with an estimate: $0.05 for
  a page, up to $0.24 for a reading or a plan. It does so when the runner takes the manga up again.

---

# Part 1: Prepare the server

These steps fit the release that runs now as well. You can do them days before.

## Step 1: Look at the server

**Do** Run these. They change nothing.

```sh
systemctl show <api service> <runner service> <worker service> -p Id -p OOMPolicy -p KillMode -p MemoryMax -p SystemCallFilter -p TimeoutStopUSec -p LimitNOFILESoft
pgrep -af "app.main:app|app.serve|app.runner"
pgrep -af multiprocessing.spawn
free -h
df -h <storage folder>
findmnt -T /tmp -o TARGET,FSTYPE
sudo nginx -T 2>/dev/null | grep -niE "client_body_temp_path|proxy_request_buffering|proxy_cache|sub_filter|content-security-policy|worker_connections"
nginx -V 2>&1 | tr ' ' '\n' | grep client-body-temp
```

And in mongosh: `db.version()`

LOOK: does anything ask the site's address `/` again and again and want the answer 200 (a monitor, the proxy, the host of the server)? The new
release answers `/` with 307: it sends a guest to `/feed` and a signed-in person to `/shelf`. Let it ask `/api/health` instead, today.

**Check** and **If not**

The first command prints a line for every word, also when nobody has set it. Then it shows what the system does by itself.

| What | Must be | If not |
|---|---|---|
| `db.version()` | `6.0` or higher | **Stop.** The new release does not start on an older one. Upgrade MongoDB first, on another day, with a backup. |
| The first `pgrep` | One line for the API and one for the runner | Two runners: stop one for good. Two lines for the API: see the next row. No line for one of them: it does not run, or it is started under another name (its `ExecStart=` line). |
| The second `pgrep` | Prints nothing | Each line can be one more process of the API. `systemctl status <api service>` lists the API's own processes; a line that is not there belongs to another program. If it is there: take `--workers` out of the `ExecStart=` line, and `WEB_CONCURRENCY` out of the settings. The API must be one process: it keeps the uploads' turns in its memory. |
| `KillMode` | `control-group` (also when nobody has set it) or `mixed` | Step 2 below. |
| `OOMPolicy` | `continue`, for **all three** | Step 2 below. `stop` is what it says when nobody has set it. |
| `MemoryMax` | `infinity` (also when nobody has set it) | A number: step 2 below. |
| `SystemCallFilter` (API and runner) | Empty, or only `~`. Both mean that there is no filter. | Names of system calls, with or without a `~` before them: step 2 below. |
| `TimeoutStopUSec` (API and runner) | `1min 30s` or more, or `infinity`. Most systems say `1min 30s` when nobody has set it, some say `45s`. | Step 2 below. A stop of the API can take 60 seconds, when a browser has gone silent in the middle of an upload. |
| `TimeoutStopUSec` (worker) | `15min` | Step 2 below. With less, a restart cuts the calls that run on a person's own key after that time, and the person has paid for them. |
| `LimitNOFILESoft` (API) | `8192` or more | Step 2 below. The API keeps up to 300 connections open for the tabs of people with own keys. With everything else, the usual 1024 is soon used up. |
| `free`, the column `available` | 3 GB or more | See "Memory" under this table. |
| `df` | More than 15 GB available | Make room first, or give the storage a larger disk. |
| `findmnt` | Any word but `tmpfs` | `tmpfs` means that `/tmp` is in memory. A large upload would fill the memory. Step 2 below. |
| nginx: `proxy_request_buffering` | Not in the output, or `on` | Take the line with `off` out in step 3. |
| nginx: `proxy_cache` | Not in the output, or `off`, for `/api/` **and for the pages** | Take it out in step 3, and in a CDN in front of the server too. The new release gives each answer a key word of its own for its scripts (a "nonce"). A stored page would give everybody the same one. |
| nginx: `sub_filter` | Not in the output | Take it out in step 3. The same for a CDN that puts scripts into pages: the new pages do not run them. |
| nginx: `content-security-policy` | Not in the output | Take the line out **on the evening of step 8**: from then on the pages bring their own. A browser obeys both, and pages could stay blank. |
| nginx: `worker_connections` | `4096` or more | Step 3. Each open tab takes two. |
| nginx: the temporary folder (`client_body_temp_path`; without that line, the last command shows it; if that prints nothing either, it is `client_body_temp` in the folder that `nginx -V` names after `--prefix=`) | On a disk with a few GB free: `df -h <that folder>`, and not `tmpfs` | Set `client_body_temp_path` to a folder on such a disk in step 3. |

**Memory.** Each call on a person's own key is a process of its own. The worker takes about 0.6 GB, and 0.5 to 0.6 GB for each of
these: 1.6 to 1.8 GB with `RELAY_MAX_CONCURRENCY=2`, 2.6 to 3 GB with 4. A process that takes more than about 1 GB is ended; when
somebody tries to fill the memory on purpose, it can be 4.5 GB with 4 for a moment. (Measured on a Mac, not on Linux.) Is less
than 3 GB available? Then write `RELAY_MAX_CONCURRENCY=1` in step 7, in each file, or leave own keys closed.

**Undo** Nothing has changed.

## Step 2: The services

The new release opens PDFs in a process of their own, one for the API and one for the runner. Each may use up to 1500 MB of memory.
A PDF that needs more is refused, and the service must go on. The worker has processes of its own too, for calls on a person's key.
When the memory runs out, Linux ends one of them, and by default systemd then stops the whole service. The first line below prevents that.

**Do** First keep a copy: `systemctl cat <api service> <runner service> <worker service> > <backup folder>/services-before.txt`

Then `sudo systemctl edit <api service>`. Write these lines and save:

```ini
[Service]
OOMPolicy=continue
LimitNOFILE=8192
```

The same with `<runner service>`, without the last line:

```ini
[Service]
OOMPolicy=continue
```

And with `<worker service>`. The second line gives the calls at work the time to end before a restart:

```ini
[Service]
OOMPolicy=continue
TimeoutStopSec=900
```

Add another line under them **only if step 1 showed that this service needs it**:

| Step 1 showed | Add this line |
|---|---|
| `MemoryMax` of the API or the runner was a number | `MemoryMax=` and that number plus 1572864000 |
| `MemoryMax` of the worker was a number under 4 GB | `MemoryMax=4G` |
| `SystemCallFilter` of the API or the runner showed names of system calls | `SystemCallFilter=@resources`. **Never add this line where it was empty or only `~`**: it would forbid nearly everything, and the service would not start. |
| `KillMode` was another word | `KillMode=control-group` |
| `TimeoutStopUSec` of the API or the runner was under 1min 30s | `TimeoutStopSec=90` |
| `/tmp` was `tmpfs` (only for the API) | `Environment=TMPDIR=` and a folder on the disk. Make the folder first. It must belong to `<service user>`. |

Restart all three, when no manga of the owner is being drawn: `sudo systemctl restart <runner service>`, then
`sudo systemctl restart <worker service>`, then `sudo systemctl restart <api service>`.

**Check**

- The `systemctl show` line of step 1 shows the new values, for **all three** services.
- `systemctl is-active <api service> <runner service> <worker service>` says `active` three times.
- `/api/health` on the live site says ok.

**If not** Read `sudo journalctl -u <the service> -n 50`. Take out the line you added last, and restart.

**Undo** Run `sudo systemctl edit <the service>` again, take your lines out, save, and restart. Your copy shows how it was.

## Step 3: The proxy

Six things: a limit for every address that writes, a limit on requests that are open at once, the size of a request, two
lines that ask the API not to hang up right after its answer (`proxy_http_version` and `Connection`), a closed door for the addresses
that only the server itself may use, and the way for the open tabs that draw with a person's own key. Without the two lines, 2 of 100
early refusals of an upload reached the browser as a broken 502: the API had hung up while nginx was still sending.

**LOOK first: whose address does nginx see?** Run `sudo tail -n 50 <the access log of the site>`. The first word of each line is an
address. Different visitors must have different ones. If all lines have the same address, or only addresses of a service in
front of your server, **do not go on with this step**: the limits would count all visitors as one person. The real address must
be set up first (nginx's `real_ip_header` and `set_real_ip_from`).

**Do**

1. Keep a copy of the site file: `sudo cp <site file> <backup folder>/site-before.conf`, and of nginx's main file:
   `sudo cp /etc/nginx/nginx.conf <backup folder>/nginx-before.conf`
2. Above the `server { }` block, beside the line for `google_start` from step 2, add:

   ```nginx
   # empty for reading, so that reading is not counted
   map $request_method $who_writes {
       default $binary_remote_addr;
       GET     "";
       HEAD    "";
   }
   limit_req_zone  $who_writes         zone=writes:10m rate=30r/m;
   limit_conn_zone $binary_remote_addr zone=open_requests:10m;
   limit_conn_zone $binary_remote_addr zone=open_uploads:10m;
   ```

3. In the `/api/` block, add these lines. Its other lines stay as they are:

   ```nginx
       client_max_body_size 128k;
       limit_conn open_requests 100;
       limit_conn_status 429;
       limit_req zone=writes burst=20 nodelay;
       limit_req_status 429;
       proxy_http_version 1.1;
       proxy_set_header Connection "";
   ```

   If one of them is there already with another value, change that line. nginx refuses the same line twice.
   If the `/api/` block has no `proxy_set_header` line of its own, copy those of the `server { }` block into it as well. One such
   line in a block switches off all that come from outside it.

4. Before the `/api/` block, add a block for uploads:

   ```nginx
   location = /api/upload {
       client_max_body_size 62m;
       limit_conn open_uploads 4;               # not open_requests: pages that are loading would count too
       limit_conn_status 429;
       limit_req zone=writes burst=20 nodelay;
       limit_req_status 429;
       proxy_pass http://<upstream>/upload;     # with /upload at the end, and nothing after it
       proxy_http_version 1.1;
       proxy_set_header Connection "";
       # then the same other proxy lines (headers, timeouts) as the /api/ block
   }
   ```

5. Before the `/api/` block, close the addresses that are for the server itself:

   ```nginx
   # Only the agent worker calls these, on this server and not through nginx.
   location ^~ /api/internal {
       return 404;
   }
   ```

   nginx must answer 404 for `/internal` from outside: the relay's door does not look at where a call comes from (a good ticket with a stranger's
   Host got 200).
6. Beside it, the way for the open tabs. It is a WebSocket, so it cannot use the `/api/` block, whose `Connection ""` would close it:

   ```nginx
   location = /api/relay {
       limit_conn open_requests 100;
       limit_conn_status 429;
       proxy_pass http://<upstream>/relay;      # with /relay at the end, and nothing after it
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_read_timeout 120s;                 # must be over 90: a laptop that sleeps is noticed after about 90 seconds
       # then the same other header lines (Host, X-Forwarded-...) as the /api/ block, but not its timeouts
   }
   ```

7. In nginx's main file (`/etc/nginx/nginx.conf`), if step 1 showed less than 4096: `worker_connections 4096;` in the `events { }` block, and
   above that block a line `worker_rlimit_nofile 8192;`
8. What step 1 said about `proxy_request_buffering`, `proxy_cache`, `sub_filter` and the temporary folder. Leave `Cache-Control` as it is.
9. Test the files: `sudo nginx -t`. Only if it says `test is successful`: `sudo systemctl reload nginx`

What the numbers mean: one address may write 20 times at once, and then once every 2 seconds. Uploading, saving, starting a
manga and reporting are writes. No person comes near that. Reading is not counted. One address may have 4 uploads open at once and,
counted apart, 100 other requests, the open tabs with them. 62 MB is just above the largest upload that the API
takes (a PDF of 60 MB and 1 MB for the form). Every other request may have 64 KB; the API itself refuses more.

**Check**

- From your own computer, 30 writes in a row. They change nothing, because the API refuses them:

  ```sh
  for i in $(seq 30); do curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<the live site>/api/auth/signout; done | sort | uniq -c
  ```

  About 21 times `403`, and about 9 times `429`. Wait a minute before you go on: your own address is slowed down now.
- The same with reading: put `-X GET` for `-X POST` and `/api/health` for `/api/auth/signout`. 30 times `200`.
- The owner signs in and adds a PDF of a few MB. It works.
- The inner addresses are closed, and by nginx itself. From your own computer:

  ```sh
  curl -s https://<the live site>/api/internal/relay/v1/messages
  ```

  It prints nginx's own small page with `404 Not Found`. If it prints `{"detail":"Not Found"}`, the API has answered: the block of item 5 is not used.
- The Checks of step 5 in `STEP2-GO-LIVE.md` still pass.

The way for the open tabs can be tried only when own keys are open. Step 12 does it.

**If not**

- No `429` at all: the lines are in another `server { }` block than the live one.
- An upload on the site answers 413 or 404: the block for uploads is not used, its `client_max_body_size` line is missing, or its
  `proxy_pass` line does not end with `/upload`.
- Anything else that worked before and does not now: do the Undo, and look at the two blocks in peace.

**Undo** `sudo cp <backup folder>/site-before.conf <site file>` and `sudo cp <backup folder>/nginx-before.conf /etc/nginx/nginx.conf`, then
`sudo nginx -t`, then reload.

Good to know: nginx takes in a whole upload before it asks the API. So a person whose upload is refused hears it only after the
whole file was sent. That is how it is meant. All these lines were tried with nginx 1.27 and with curl, not with Safari.

## Step 4: An alert for the disk

**Do** LOOK: is there an alert already (from the host of the server, or a monitor)? Set it to go off when `<storage folder>` has
**less than 15 GB** free. If there is none, set one up. Until then look once a week: `df -h <storage folder>`.

Why 15: under 10 GB, page pictures of books are drawn again each time, and the site gets slower. Under 5 GB, uploads are refused.

**Check** The alert reaches a person: let it send a test.

**If not** Do not open making (step 13) without an alert or a person who looks.

**Undo** Not needed.

Good to know: the folder `<storage folder>/cache` holds only page pictures. It may be emptied at any time; they are drawn again.
**Never empty `<storage folder>/pdfs`.**

---

# Part 2: The release

Steps 5 to 9 belong to one sitting. Plan two to three hours. From step 5 to the end of step 8 nobody adds a book or starts a manga (only
the owner could). The site is away once, for about 5 minutes, in item 3 of step 8. All that takes long is done before that, while the old
release runs.

**Before you begin:** look at the date of the Privacy page in the new release. It is `PRIVACY_UPDATED` in `frontend/lib/words.ts`. It must be
today. If it is not, have it changed first, there and in `frontend/components/privacy/PrivacyScreen.test.tsx`, which checks it: the screens
are built with it.

## Step 5: Back up the database and the PDF files

The database first, then the files. The other way round, a book could be in the backup without its file.

**Do**

1. Make the file `<backup folder>/db.yaml` with one line, `uri: <the service's MONGODB_URL>`. Then `chmod 600 <backup folder>/db.yaml`
   LOOK: if the address ends in the name of a database, such as `/admin`, `mongodump` stops with "Cannot specify different database". In this
   file, write `/?authSource=admin` in the place of `/admin` (and a `&` in the place of a `?` that came after it).
2. The database:

   ```sh
   mongodump --config <backup folder>/db.yaml --db <DB_NAME> --out <backup folder>/mongo
   ```

3. The PDF files:

   ```sh
   sudo tar -C <storage folder> -cf <backup folder>/pdfs.tar pdfs
   ```

4. The settings: `sudo cp <env file> <backup folder>/`, for each of the files. They hold secrets: the folder stays closed.

**Check**

- `mongodump` ends with lines that say `done dumping`, one of them for `library_books`.
- These two numbers are the same:

  ```sh
  sudo tar -tf <backup folder>/pdfs.tar | grep -vc '/$'
  sudo find <storage folder>/pdfs -type f | wc -l
  ```

**If not** Look at the free disk (`df -h <backup folder>`), and make the backup again. Do not go on without it.

**Undo** Nothing has changed. Keep the backup until two weeks after step 8, also when step 13 comes later: the Privacy page names that time. Then
delete it: it holds secrets and people's data.

## Step 6: Make the new release ready, and count what stands in the way

The new release is built in a folder of its own while the old one runs. Nobody notices it, and the old folder stays whole for going back.

It allows one open manga for each book. If the database holds two, neither the API nor the runner starts. So count **before** it starts.

**Do**

1. Make the new release ready. Work as the user that the old folder belongs to (`ls -ld <old release folder>`), so that the services can read the
   new one too. It takes about 1 GB of disk, and the build up to 2 GB of memory for about a minute.
   1. Put its code into the `<new release folder>`. **The folder must be new and empty before that, or a fresh `git clone`.** Never copy the code
      over the folder that runs, or over any older one. A service that restarts by itself would start the new code too early, and files that the new
      release does not have any more would stay: the build then ends with "You cannot have two parallel pages that resolve to the same path".
   2. LOOK: what do the services and nginx take from the old folder?

      ```sh
      systemctl cat <api service> <runner service> <worker service> <screens service> | grep -n "<old release folder>"
      sudo nginx -T 2>/dev/null | grep -n "<old release folder>"
      sudo find <old release folder> -maxdepth 2 -name ".env*"
      ```

      Keep the output: step 8 needs it.
      - A file `.env` in the old `backend`: the services read it today, and in the new folder they would not. Write its lines into the `<env file>` now, for the
        API and for the runner, but none whose name is there already, and never `MINIMAX_API_KEY`: only the worker has that. The release that runs does not mind.
      - The `<storage folder>` lies in the old folder: then the old folder must never be deleted.
   3. Install its packages and build its screens. The Python packages go into an environment of their own, **never into the one of the running release**.
      `<the address of the API>` is the value that the site is always built with: `/api`, or `https://<the live site>/api`.

      ```sh
      cd <new release folder> && pnpm install --frozen-lockfile; echo "ended with $?"
      <service python> -m venv <new backend folder>/.venv; echo "ended with $?"
      <new python> -m pip install -r <new backend folder>/requirements.txt; echo "ended with $?"
      cd <new release folder>/frontend && npm ci && NEXT_PUBLIC_API_URL=<the address of the API> npm run build; echo "ended with $?"
      ```

      Go on only when each of the four says `ended with 0`.
   4. Try the screens on a port that nothing uses:

      ```sh
      cd <new release folder>/frontend && npx next start -p 3999 -H 127.0.0.1
      ```

      In a second window, `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3999/feed` says `200`. Then end the first one with Ctrl-C. Start no
      service from the new folder yet.
2. Look whether the program sees the live site: run the command with the word `leftovers`. It only reads.
3. Count: run the command with the word `step3`. Without a second word it only reads.
4. **Only the first time. After a going back, skip this item and its line under "Check"**: members own books by then, and that is
   right. Look whether every book belongs to the owner. In mongosh:

   ```js
   db.users.find({ role: "owner" }, { _id: 1 })
   db.library_books.distinct("owner_id")
   db.library_books.countDocuments({ owner_id: null })
   ```

**Check**

- `leftovers` prints five numbers. `books` is the number of books on the site, not 0. `pdf_files` is not 0 either. (Keep the output for
  step 9. Item 5 there says what the lines above the numbers mean.)
- `step3` prints five numbers. The first two must be 0:

  ```
  books_with_two_open_editions: 0
  people_with_two_open_runs: 0
  books_put_in_feed: <a number>
  public_books_without_a_first_page: <a number>
  of_these_with_other_pages: <a number>
  ```

- `books_put_in_feed` is the number of manga that the new release can show (private ones count too). It is not 0 if the site has manga.
- **Write the last two numbers down, and tell the owner before you go on.** Guests see these public books today. In the new release nobody but
  their maker and the owner sees them, because their first page was never drawn. `of_these_with_other_pages` says how many of them have other pages
  that people can read today. Nothing is deleted: such a book is seen again once its first page is drawn (that costs money, so
  it is the owner's choice). The lines above the numbers name them:
  `public book without a first page: book=<its id> other_pages=yes`. Their titles, in mongosh:

  ```js
  db.library_books.find({ _id: { $in: [ObjectId("<an id>"), ObjectId("<an id>")] } }, { title: 1 })
  ```

- In mongosh (only the first time): the first line shows one person. The second shows one value, with the same 24 characters. The third
  is `0`.

**If not**

- `ensurepip is not available`: install the system's package for it (on Debian and Ubuntu `python3.12-venv`, with the number that
  `<service python> --version` says), and make the environment again.
- The screens answer `500` on the spare port: they were built with a wrong `<the address of the API>`. The build does not notice that. Build them again.
- `books: 0`: it is the wrong database, and the zeros of `step3` mean nothing. Look at the `<env file>` in the command.
- `There is no folder ...`, or `pdf_files: 0`: `STORAGE_DIR` is not in the `<env file>`, or names another folder. The default is the folder `storage` beside `backend`, so a release
  in a new folder would not find its PDFs. Write the full path of the live `<storage folder>` into the `<env file>`, for the API **and** the
  runner. Then run it again.
- One of the first two counts of `step3` is not 0. The lines above the counts name the books, the editions (one edition is one manga) and the jobs. Then:
  1. In the site as it runs now, the owner opens each named book and stops the manga that is not wanted. One may stay.
  2. If that does not work, do it by hand in mongosh, for the older edition and for the older job. The older one is named first:

     ```js
     db.editions.updateOne({ _id: ObjectId("<the edition's id>") }, { $set: { status: "cancelled" } })
     db.generation_jobs.updateOne({ _id: ObjectId("<the job's id>") }, { $set: { status: "cancelled", cancel_requested: true } })
     ```

     `modifiedCount: 1` is right.
  3. Run `step3` again, until both are 0.

- `books_put_in_feed: 0`, but the site has manga: either `step3 --apply` has run before (that is fine: the last two numbers are the right ones
  then, too), or it is the wrong database.

- Item 4 shows something else, **and members could never add books on this site before**: the owner's address was changed after step 2, and
  the books did not move. Do "Changing a setting later" in `STEP2-GO-LIVE.md` first. **Never do that after a going back**: it could give
  members' books to the owner.

**Undo** Delete the `<new release folder>`, if you do not go on. A manga that was stopped keeps its pages.

## Step 7: Write the settings, with making and own keys closed

**Do**

1. Write these four lines into the `<env file>` of the API **and** into the one of the runner. If both read the same file, write them
   once.

   ```
   MAKING=owner
   FREE_DAILY_USD=10
   OWN_KEY=off
   RELAY_MAX_CONCURRENCY=2
   ```

2. Write these two lines into the settings file of the agent worker (`systemctl cat <worker service>` names it):

   ```
   RELAY_URL=http://127.0.0.1:<port of the API>/internal/relay
   RELAY_MAX_CONCURRENCY=2
   ```

   The first is the API's own address on this server, with its port, and never the site's address: nginx answers 404 there. The second is the
   same number as in item 1.

If a deploy script writes these files, change the script too.

**Check**

- For the files of the API and the runner: `sudo grep -cE '^(MAKING|FREE_DAILY_USD|OWN_KEY|RELAY_MAX_CONCURRENCY)=' <env file>` says `4`.
- For the file of the worker: `sudo grep -cE '^(RELAY_URL|RELAY_MAX_CONCURRENCY)=' <the worker's file>` says `2`.

**If not** A higher number: a line is there twice. Take one out.

**Undo** Take the lines out. The release that runs now does not know them.

## Step 8: Deploy

**The server and the screens go live together.** Never leave one of them on the old release overnight.

**The feed.** The new release shows people only the manga that stand in the feed. The books from before get their place by a command, item 2
below. Without it guests find none of the old manga until the new runner has started, and the welcome page has no sample.

**Do**

1. In mongosh, `db.generation_jobs.countDocuments({ status: { $in: ["queued", "running"] } })` says `0`. If not, wait until the manga is done.
2. Put the old manga in the feed, **while the old release still runs**: the command of step 6, with two words at the end: `step3 --apply`. It
   prints the five numbers of step 6 again. The old release does not know the feed, so nothing changes for anybody yet.
3. Switch over to the new folder. **The site is away from the stop of the API until it answers again.** Count on about 5 minutes: the stop can take 60
   seconds, the start takes a few, and the rest is your typing. So have the lines of the second and the third point below ready in a text file. If a script
   deploys the site, do not use it today: it would build or copy in the folder that runs. This is the order:
   1. Stop the runner, then the API. The API can take 60 seconds to stop.
   2. **Point the services at the new folder.** `sudo systemctl edit <runner service>`, and add these lines under the ones of step 2. The first `ExecStart=`
      takes the old command away:

      ```ini
      WorkingDirectory=<new backend folder>
      ExecStart=
      ExecStart=<new python> -m app.runner
      ```

      The same for `<worker service>` and `<screens service>`: keep the command that each has now, and put the new folder in the place of the old one, in every line that
      step 6 showed. The screens have no lines of step 2: begin there with `[Service]`. An `EnvironmentFile=` stays as it is. If the services name a link, such as
      `current`, that points at the old folder, set the link to the new one instead. If nginx showed a line, change that too, `sudo nginx -t`, and reload.
   3. **The start command of the API is a new one.** `sudo systemctl edit <api service>`, and add these lines under the ones of step 2:

      ```ini
      WorkingDirectory=<new backend folder>
      ExecStart=
      ExecStart=<new python> -m app.serve --host 127.0.0.1 --port <port of the API>
      ```

      The user and the settings stay. The new command knows `--host`, `--port` and `--log-level`, nothing else. Leave out
      `--workers` and everything with `--ws-`. If the old command had `--forwarded-allow-ips`, write its value as `FORWARDED_ALLOW_IPS=` into the
      `<env file>` of the API. The variables `UVICORN_...` are not read any more. With any other option, ask the person who knows the code first.
   4. Look before you start anything. Each `WorkingDirectory=` lies in the new folder (or names the link), and the old folder is nowhere:

      ```sh
      systemctl show <api service> <runner service> <worker service> <screens service> -p Id -p WorkingDirectory -p ExecStart
      ```

   5. Restart the agent worker (it still runs), then start the API. Wait until `/api/health` says ok. The first time
      it takes 1 or 2 seconds longer: the API builds two new indexes (`feed_order` and `drawn_pages`) before it answers.
   6. Start the runner. Restart the screens (they still run, too). The site is back.
   7. If step 1 found a line with `content-security-policy` in nginx: take it out now, `sudo nginx -t`, and reload.
4. The same command once more, with `step3 --apply`: for a manga that the old release drew after item 2. (The new runner does the same
   at each start. So this is only to be sure.)

Leave the old folder as it is: going back needs it whole. If a script deploys the site, change it to the new folder before its next run.

**Check**

- `/api/health` says ok.
- **A page opens.** This says `200`:

  ```sh
  curl -s -o /dev/null -w '%{http_code}\n' https://<the live site>/feed
  ```

- **All four run in the new folder.** Each line ends in a path in the `<new release folder>`:

  ```sh
  for s in <api service> <runner service> <worker service> <screens service>; do
    echo "$s $(sudo readlink /proc/$(systemctl show -p MainPID --value $s)/cwd)"
  done
  ```

- **The API runs with the new command.** The line holds `-m app.serve`:

  ```sh
  sudo cat /proc/$(systemctl show -p MainPID --value <api service>)/cmdline | tr '\0' ' '; echo
  ```

- The command of item 2 printed five numbers and not `Nothing was written`. The one of item 4 says `books_put_in_feed: 0`, or a small number if
  the old release drew something meanwhile.
- In a private window, `/api/auth/me` holds `"making":"owner"`.
- The log of the runner (`sudo journalctl -u <runner service> -n 50`) has a line `job runner ... started`.
- **Both services have the settings.** This prints four lines for each service, `MAKING=owner`, `FREE_DAILY_USD=10`, `OWN_KEY=off` and
  `RELAY_MAX_CONCURRENCY=2`:

  ```sh
  for s in <api service> <runner service>; do
    echo "$s"
    sudo cat /proc/$(systemctl show -p MainPID --value $s)/environ | tr '\0' '\n' | grep -E '^(MAKING|FREE_DAILY_USD|OWN_KEY|RELAY_MAX_CONCURRENCY)='
  done
  ```

- **The worker has its settings.** This prints the two lines of step 7, with the same `RELAY_MAX_CONCURRENCY` as the runner's. If it prints `AGENT_MAX_CONCURRENCY` too, that must be 4: so many calls run at
  once on the site's key. (Without the line it is 4 as well.) Up to 2 more run on people's own keys, and cost the site nothing.

  ```sh
  sudo cat /proc/$(systemctl show -p MainPID --value <worker service>)/environ | tr '\0' '\n' | grep -E '^(AGENT_MAX_CONCURRENCY|RELAY_URL|RELAY_MAX_CONCURRENCY)='
  sudo journalctl -u <worker service> --since "15 min ago" | grep "RELAY_URL is not set"
  ```

  The second command prints nothing.

- The owner is signed in and opens `/api/status`. It says `"running":true` for the runner, `"key_set":true` for the worker, and
  `"cap_usd":10.0` in `free_today`.

**If not**

- The API or the runner does not start, and its log says `The database holds rows that a new unique index does not allow`: go back to
  step 6: run `step3`, and do what "If not" says there, by hand.
- The command says `Nothing was written. Both of these must be 0 first`: step 6 again, "If not". Do not deploy before it is right.
- The log says `No module named 'python_multipart'`: the service runs with the old Python, not with `<new python>` (items 2 and 3 of the order above).
- `/api/health` says ok, but every page answers `500`: the screens were built with a wrong `NEXT_PUBLIC_API_URL`, and the try of step 6 was left out. Put the
  value right, build the screens again in the new folder, and restart them.
- The log of the API says `unrecognized arguments`: an option of the old command is still in the new one (item 3 of the order above).
- The line of the start command holds `uvicorn` or `app.main:app` and no `app.serve`: the lines of item 3 of the order are not used. The site works like that,
  but own keys stay closed.
- The log of the worker says `RELAY_URL is not set to an address on this machine`: the line is missing, or its address does not begin with
  `http://127.0.0.1:`.
- The log says `validation error for Settings`: the line under it names the setting with the wrong value.
- A service prints fewer lines: it reads another file than you think (`systemctl cat`). A file `.env` in its folder counts for the
  service, but does not show here: move the lines into the `<env file>`.
- `/proc/0/environ: No such file or directory`: that service does not run.
- The worker prints another `AGENT_MAX_CONCURRENCY` than 4: take the line out of its settings file, and restart it. A higher number costs more in a
  day than this page says.
- The site stays down and you do not find out why in 15 minutes: "Going back to the release before", below.

**Undo** "Going back to the release before", below. As long as making is closed, nothing is lost by it.

## Step 9: Look at the new release

**Do and check**, one after the other:

1. **PDFs have their limit.** The owner adds a new PDF, waits until the book page says that it was read, and opens one of its PDF pages. Right
   after that:

   ```sh
   for p in $(pgrep -f app.pdf_child); do sudo grep "Max address space" /proc/$p/limits; done
   sudo journalctl -u <api service> -u <runner service> --since "1 hour ago" | grep -E "does not limit the memory|could not be started|it did not start"
   ```

   The first prints two lines, each with `1572864000`. The second prints nothing. Then the owner can remove the PDF again.
   If the first prints only one line, one service has not opened a PDF yet: open a PDF page that nobody has looked at, and try again.
   If the first says `unlimited`, or the second finds a line, the system call filter of step 2 is still in the way. Do not open
   making before this is right.
2. **A member.** Sign in with a second Google account in a private window, and open `/upload`. It says "Making new manga is closed right
   now." There is no place to add a PDF.
3. **A guest.** In another private window: the public shelf shows, a public manga opens, and no private book shows (step 7 of
   `STEP2-GO-LIVE.md`).
4. **Names on old books.** The release before took a book's title and author from the PDF's hidden data too, where a computer writes the name of
   its user, or of a file. The name of a section can be that of a file, too. No page shows them, but the site shows them to everybody. New books
   are read without them. For the old ones, while no manga is being drawn: run the command with the word `names`. It reads each PDF again (some
   seconds for each) and writes nothing. It prints eight numbers:

   ```
   books: <a number>
   books_with_a_hidden_title: <a number>
   books_with_a_hidden_author: <a number>
   books_with_a_file_as_a_section_name: <a number>
   books_put_right: 0
   books_skipped: 0
   books_at_work_left_alone: 0
   books_not_read: 0
   ```

   **The second, the third and the fourth are 0:** all is well. Else there is a line above the numbers for each book, with its id, and what would become of
   its title and its author: `stays`, `goes` (nothing comes in its place), or `another` (one that a page shows comes in its place). `sections` counts the names that
   are those of files. An address or a telephone number that the release before took for a name is in the list too. An author that is empty stays empty.

   **A name in that list can be right:** a cover can be a picture, or spell the name in another way. So first keep the old names, in mongosh:

   ```js
   const ids = ["<an id>", "<an id>"]
   const old = {
     books: db.library_books.find({ _id: { $in: ids.map(id => ObjectId(id)) } }, { title: 1, author: 1, title_from_file: 1 }).toArray(),
     sources: db.book_sources.find({ book_id: { $in: ids } }, { book_id: 1, title: 1, author: 1, "sections.id": 1, "sections.title": 1 }).toArray()
   }
   require("fs").writeFileSync("<backup folder>/names-before.json", EJSON.stringify(old, null, 1), { flag: "wx" })
   ```

   If it says `EEXIST`, there is a copy already: keep it, and take another name for this one.
   - The owner reads the file. The id of each book whose names are right goes into the command: `names --skip <an id> --skip <an id>`. Write these
     ids down: they are needed each time.
   - Then add the word `--apply`. After that the command with the same `--skip`, but without `--apply`, says 0 for all three. In the place
     of a title that goes, its maker reads the name of the file, and others "Untitled book".
   - **What the command leaves:** the pages that are drawn, and what the model wrote in its notes and its plan, such as the line that tells what the book is
     about. The owner looks through the manga of each book in the file, and makes it private if it shows such a name.
   - `books_at_work_left_alone` is not 0: a manga of that book is being drawn, or waits for the review of its plan. Do all of this again after that.
   - `books_not_read` is not 0: the PDF is gone, broken, or not the one that was added. The owner looks at the book on its page. If a name there is
     that of a computer's user or of a file, keep the old names as above, and take the title and the author away by hand. `files` are the
     sections with the name of a file; leave it as `[]` if there is none:

     ```js
     const id = "<its id>", files = ["<the name of a file>", "<another>"]
     const its = db.editions.find({ book_id: id }).toArray().map(e => String(e._id))
     db.library_books.updateOne({ _id: ObjectId(id) }, { $set: { title_from_file: true, author: "" } })
     const all = [["book_sources", { book_id: id }, "", ""], ["book_understandings", { book_id: id }, "understanding.", "Untitled"],
       ["edition_artifacts", { edition_id: { $in: its }, kind: "understanding" }, "content.", "Untitled"]]
     all.forEach(([name, which, at, title]) => {
       db[name].updateMany(which, { $set: { [at + "title"]: title, [at + "author"]: "" } })
       db[name].updateMany({ ...which, [at + "sections.title"]: { $in: files } }, { $set: { [at + "sections.$[it].title"]: "Section" } }, { arrayFilters: [{ "it.title": { $in: files } }] })
     })
     ```

   **Undo this item**, for the books whose ids you write into the first line. The file goes with the backup of step 5, two weeks after step 8: after that
   there is no undo.

   ```js
   const back = ["<an id>", "<an id>"]
   const kept = EJSON.parse(require("fs").readFileSync("<backup folder>/names-before.json", "utf8"))
   kept.books.filter(b => back.includes(String(b._id))).forEach(b =>
     db.library_books.updateOne({ _id: b._id }, { $set: { title: b.title, author: b.author, title_from_file: b.title_from_file === true } }))
   kept.sources.filter(s => back.includes(s.book_id)).forEach(s => {
     const editions = db.editions.find({ book_id: s.book_id }).toArray().map(e => String(e._id))
     const places = [["book_sources", { book_id: s.book_id }, "", s.title], ["book_understandings", { book_id: s.book_id }, "understanding.", s.title || "Untitled"],
       ["edition_artifacts", { edition_id: { $in: editions }, kind: "understanding" }, "content.", s.title || "Untitled"]]
     places.forEach(([name, which, at, title]) => {
       db[name].updateMany(which, { $set: { [at + "title"]: title, [at + "author"]: s.author } })
       s.sections.forEach(one => db[name].updateMany({ ...which, [at + "sections.id"]: one.id }, { $set: { [at + "sections.$[it].title"]: one.title } }, { arrayFilters: [{ "it.id": one.id }] }))
     })
   })
   ```

   A title that was made from a file name can hold a person's name, too. New books do not show such a title to
   others; books from before this release do. In mongosh:

   ```js
   db.library_books.find({ visibility: { $ne: "private" }, title_from_file: { $ne: true } }, { title: 1 })
   ```

   Read the titles. For each one that is a file name or a code of 64 characters:

   ```js
   db.library_books.updateOne({ _id: ObjectId("<its id>") }, { $set: { title_from_file: true } })
   ```

   Others now read "Untitled book". The owner of the book still sees the title. To undo it, write `false`.
5. **What is left over.** Run the command with the word `leftovers` again (or read the output of step 6). It deletes nothing. It lists:
   - `no row names this file`: a PDF that no book uses. A file of today may be an upload that is under way.
   - `the owner of this book is gone`: a book that nobody can open any more, because its person is gone.
   - `set aside, but a book still needs it`: a removal was stopped in the middle, and this may be the book's **only** copy. **Never delete
     it.** Give the file its name back: the same name without the last two parts (the 32 characters and `.gone`).

     ```sh
     sudo mv -n <storage folder>/pdfs/<name>.pdf.<32 characters>.gone <storage folder>/pdfs/<name>.pdf
     ```

     Run `leftovers` again. If the line is still there, a broken file has the short name. Tell the person who knows the code.

   **Delete nothing today.** Give the list to the person who knows the code. If `pdf_files_that_no_row_names` is nearly as high as `pdf_files`, the
   program looks at the wrong database or the wrong folder.
6. **The times that the Privacy page names.** If one of them is not so, put it right before step 13:
   - Logs stay for 14 days: `sudo journalctl -o short-iso | head -n 2` shows no day before that, and `sudo find /var/log/nginx -type f -mtime +14` prints
     nothing. If not: `MaxRetentionSec=14day` in `/etc/systemd/journald.conf`, `daily` and `rotate 14` in `/etc/logrotate.d/nginx`.
     **Ask the owner before you set the first one. CAN'T BE UNDONE:** it is for the whole server. It also deletes the logs of every other program on
     it that are older than 14 days. (nginx's lines are for all sites of that nginx.)
   - Nightly backups stay for 7 days, on this server: `sudo find <nightly backups> -type f -mtime +7` prints nothing, and with `-mtime -1` it
     prints the one of last night.
   - The backup of step 5 goes two weeks after step 8: write that day into your calendar now.
7. **The feed, as a guest.** In a private window. Only open pages and look: no button has to be pressed.
   - `/` leads to `/feed`. A page of a manga shows, with its title and its maker's handle. The arrow key down, or a swipe up on a phone, brings
     the next one, and after the last one the feed says "You’re caught up."
   - The feed has this many manga (in mongosh). Count them by going through it, or go to the end and see that it is about right:

     ```js
     db.library_books.countDocuments({ visibility: { $in: ["public", null] }, hidden_at: null, owner_id: { $ne: null }, feed_at: { $ne: null } })
     ```

   - No private manga is in it, and no book without a drawn first page.
   - `/shelf` shows the same manga on the stand "Public manga".
8. **The feed, as a member.** With the second Google account: `/` leads to `/shelf`, with the row "Saved from the feed" under the person's own
   manga (it is empty and says so, as long as nothing was saved). `/feed` shows the same manga as for the guest.
9. **The owner's hands.** The owner goes through the feed on a real iPhone with a finger, and on a computer with a real mouse wheel. One swipe, or one notch
   of the wheel, is one manga. Both were tried with programs only.
10. **Reports.** The owner opens Settings: there is a chapter "Reports", and it says "No reports." A member's Settings do not have it.
11. **The log of the feed.**

    ```sh
    sudo journalctl -u <runner service> --since "1 day ago" | grep -E "is not in the feed with edition|could not put every manga in the feed|manga in the feed whose place was lost"
    ```

    Look again after a week, and whenever somebody says that a finished manga is seen by nobody. Better: let your monitor look for the first two.

    | The line | What it means | What to do |
    |---|---|---|
    | nothing | All is well. | Nothing. |
    | `put <a number> manga in the feed whose place was lost` | The runner has found and repaired it. | Nothing. |
    | `book <id> is not in the feed with edition <id>: ...` | A manga is drawn, but only its maker sees it, or others still see the one before it. | `step3 --apply` (item 2 of step 8), or restart the runner while nothing is drawn. |
    | `could not put every manga in the feed whose place was lost: ...` | The repair itself did not work. | `step3 --apply`. If that fails too, tell the person who knows the code. |

12. **The pages bring their own rules for scripts.** Run this twice, from your own computer:

    ```sh
    curl -sI https://<the live site>/shelf | grep -i content-security-policy
    ```

    Each time it is **one** line, and the word after `nonce-` is another one. Two lines: nginx or a CDN still adds one of its own. The same word twice:
    something stores the pages. For both see step 1. Without that, somebody else's script could run beside a person's key.
13. **The API does not explain itself.** `curl -s -o /dev/null -w '%{http_code}\n' https://<the live site>/api/docs` says `404`. If it says `200`: take `API_DOCS` out of the
    API's `<env file>`.
14. **Own keys are closed.** The owner opens Settings: "My own key" is nowhere to be chosen.

**Undo** Item 4 has its own. For the rest there is nothing to undo.

**How a manga is hidden.** Anyone can report a manga, signed in or not ("More about this manga", beside Save). The owner sees the reports in
Settings, "Reports", and presses "Hide this manga" there: then only its maker and the owner see it. "Show it again" undoes it.

- The site does not write to the owner when a report comes. So the owner looks there, once a day in the first weeks.
- A manga that nobody has reported is hidden the same way: the owner reports it, and then hides it.
- If the maker removes a hidden manga and adds the same PDF again, the new one is hidden from the start. It is not in "Reports". To show it, the
  owner opens it in the reader (its maker can send the address), reports it, and presses "Show it again" in Settings.
- Nothing in the app limits how often somebody reports. The limit is the one on writes in the proxy (step 3), so that step must be done.

**You may stop here** for a day or longer. Everything is live, and making and own keys are closed.

---

# Part 3: Open making and own keys

First the site's key (steps 10 and 11), then the owner's own key (step 12), then both for everybody (step 13).

## Step 10: The new MiniMax key

**Do** In this order. The owner does items 1, 2 and 4. The key goes into no chat, no ticket and no mail.

1. Make a new key at MiniMax.
2. Put it into the settings file of the agent worker, as `MINIMAX_API_KEY`. No other service gets it.
3. `sudo systemctl restart <worker service>`, while no manga is being drawn. Do the Check.
4. Delete the old key at MiniMax. **CAN'T BE UNDONE.**

**Check**

- `/api/status`, opened by the owner, says `"key_set":true`. This only says that there is a key. Step 11 shows that it works.
- At the end the owner says: "The key is new, and the old one is deleted."

**If not** `"key_set":false`: the name in the file is wrong, or the worker did not restart.

**Undo** Until item 4: put the old key back and restart the worker. After it there is no way back: a deleted key does not return.

## Step 11: One real free manga

> **NEEDS A YES. CAN'T BE UNDONE.** It costs real money: as the site counts it, about $0.30 to $0.70 for one manga, and with the limit
> below at most about $4.30 for the whole test. MiniMax's bill is likely about half of that. The text of the book goes to MiniMax.
>
> **Ask the owner today: "May I make one real free manga, for up to $4.30?"** Without a yes, stop here.

Why this test: a free manga has 10 pages at most, and a short text gets fewer. Nobody has seen yet how the real model puts a long book into 10
pages, or a short text that is full of facts into 5. It may fail.

There is no way to open making for one person only. During the test **every signed-in person can make manga**. So choose a quiet hour, and
make the day's limit small. **Do not start within an hour before 00:00 UTC** (05:30 in India): a new day begins then with a new limit, and the
test could cost up to about $8.60.

Only when step 3 (the proxy), step 4 (the disk alert), step 9 item 1 (PDFs have their limit) and step 10 (the new key) are done.

**Do** Stay at it until item 7 is done. If you have to leave earlier, do item 7 first.

1. In the `<env file>` of the API **and** of the runner: `MAKING=open` and `FREE_DAILY_USD=1`. If a deploy script writes these files, change
   the script too, here and in item 7.
2. `sudo systemctl restart <runner service>`, then `sudo systemctl restart <api service>`
3. Run the loop with `/proc` of step 8. Both services must say `MAKING=open` and `FREE_DAILY_USD=1`, and still `OWN_KEY=off`.
4. Sign in with the second Google account, **not** the owner's: the owner's manga are not free ones and would test nothing. Add a long
   English book as a PDF, of 12,000 to 17,000 words and at most 75 pages, that is free of copyright. Start the manga.
5. Wait until it is done, about 5 to 20 minutes. Meanwhile the owner looks at `/api/status`: under `free_today`, `held_usd` is about 0.7, and
   `spent_usd` grows. Write the last `spent_usd` down: the day ends at 00:00 UTC, and then it begins at 0 again.
6. Then a **short** text with very many facts: 1,000 to 1,500 words in which nearly every sentence says something new, such as an article of an
   old encyclopedia. It gets 5 or 6 pages, and its plan must leave facts out. Take a third Google account: an account can start one free manga
   a day. If the site says "Free pages are used up for today.", the $1 is used: do this item on another day, with a new yes.
7. **Close again, whatever came out:** `MAKING=owner` and `FREE_DAILY_USD=10` in **both** files, then restart the runner, then the API. Run the loop
   with `/proc` again.

**Check**

- Both manga are complete, with 10 pages or fewer. Read them: do they tell the book? Does the short one keep the facts that matter most?
- Each account has as many free pages less as its manga has pages (`/api/auth/me` of that account, under `free`).
- MiniMax itself shows for this hour about half of `spent_usd`. If MiniMax shows more than `spent_usd`, do not open.

**If not**

- "Free pages are used up for today." right at the start: somebody else has used the $1. Close (item 7), and try again on another day.
- The manga stops or fails, or pages are missing: close (item 7). **Do not open making.** Tell the person who knows the code, with the
  lines of the runner's log. A second try costs money again, so it needs a new yes. An account can start one free manga a day.
- The manga waits and nothing happens: the runner still has `MAKING=owner`, or a manga of the owner is at work.

**Undo** The money is spent. The account can remove the book. MiniMax has had its text.

## Step 12: The owner's manga on the owner's own key

> **NEEDS A YES. CAN'T BE UNDONE.** It costs the owner's own money at MiniMax: about $0.15 to $0.35 for a manga of 10 to 13 pages. The text of
> the book and pictures of its pages go to MiniMax, under the owner's own account.
>
> **Ask the owner today, two things.** "May I send one message that is too large to the live site? It is refused, and it costs nothing."
> And: "Will you draw one manga with your own MiniMax key, for about $0.15 to $0.35 of your money?" Without a yes, leave `OWN_KEY=off`
> and go to step 13.

Why this test: **it is the first real call from a browser to MiniMax.** Everything was tried with a made-up key and a program that plays MiniMax.
How the real one answers a browser, nobody has seen yet. Only the owner can draw with an own key during this step; making stays closed.

Only when step 9, items 12 and 13, and step 10 are right, and the inner addresses are closed: do that one check of step 3 again if days have gone by.

The owner needs a MiniMax account with an API key that is paid by use, and with a few dollars of credit, no more. It must be another key than the
one of step 10: else you can't see who has paid. The key goes into the owner's browser and nowhere else: no chat, no mail, no file on the server.

**Do and check**, one after the other. If a check is not as it says, do the Undo, and tell the person who knows the code what you saw.

1. In the `<env file>` of the API **and** of the runner: `OWN_KEY=owner`. `sudo systemctl restart <runner service>`, then `sudo systemctl restart <api service>`.
   The loop with `/proc` of step 8 says `OWN_KEY=owner` twice, and still `MAKING=owner`.
2. **The API has opened them.** `sudo journalctl -u <api service> --since "10 min ago" | grep "OWN_KEY is"` prints a line with
   `OWN_KEY is owner: the open tabs are in the memory of this API, so it must run as one process`. If it says `but own keys stay closed`, the API still
   runs with the old command (step 8, item 3 of the order).
3. **The way for the open tabs.** From your own computer:

   ```sh
   curl -s -o /dev/null -D - --max-time 3 --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
     -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==' \
     -H 'Sec-WebSocket-Extensions: permessage-deflate' -H 'Origin: https://<the live site>' https://<the live site>/api/relay
   ```

   The first line says `101 Switching Protocols`, and **no** line begins with `Sec-WebSocket-Extensions`. `404`: the block for it in step 3 (item 6) is not used, or its two
   `Upgrade` lines are missing. `403`: own keys are closed (item 2), or `https://<the live site>` is not in `CORS_ORIGINS`.
   With `-H 'Origin: https://example.com'` in its place, it must say `403`.
4. **Large messages are refused.** The owner is signed in, opens the developer tools of the browser (F12) on any page of the site, and there the Console:

   ```js
   const s = new WebSocket(`wss://${location.host}/api/relay`); s.onopen = () => s.send("x".repeat(2 ** 21)); s.onclose = (e) => console.log(e.code)
   ```

   After a moment it prints `1009`, "too large".
5. **A made-up key.** The owner opens the Network tab of the developer tools and leaves it open to the end of item 7. In Settings, "Model and key", they choose "My
   own key", paste `made-up-key-0123456789` and press "Test key".
   - The site says "MiniMax said this key is wrong." If it says "MiniMax did not answer.", the browser could not read MiniMax's refusal (the Console then has a line
     with `CORS`). Then the site can't tell people whether their key is wrong or their connection is broken. Do not go on.
   - The Network tab has a request to `api.minimax.io`. Search in it (the magnifying glass) for `up-key-0123`: only requests to `api.minimax.io` hold it, none to the
     live site.
6. **The real key.** The owner pastes it and presses "Test key". The site says "Key works: MiniMax answered." This costs far less than a cent.
   - Look at the answer to this request in the Network tab (Response): the word after `"model"`. The site asks for `MiniMax-M3.1-Flash-Preview`, and MiniMax's price list names
     only `MiniMax-M3.1-Flash`. Both names are right in the answer. **Another model, or a refusal that speaks of the model: do the Undo.** The price
     and the estimate would not be true.
7. **One manga.** The owner adds a PDF of about 3,500 words that is free of copyright. The estimate says that it draws with the own key, and about $0.14 to $0.34. Start it, and
   **keep the tab open** until it is done. The owner can use other tabs meanwhile.
   - All pages are drawn. If it stops with "The answers from MiniMax could not be used.", the real answers have another form than we thought.
   - **Keep one answer.** In the Network tab, a request `messages` to `api.minimax.io` of a finished page: right click, Copy, "Copy response", into a file `answer.txt` in your
     `<backup folder>`. **Never "Copy as cURL" and never "Save all as HAR": they can hold the key.** Then:

     ```sh
     grep content_block_start answer.txt | grep -oE '"index": *[0-9]+' | sort | uniq -c
     ```

     Each line begins with `1`. A higher number means that MiniMax uses the number of a block twice in one answer. The manga can be right all the same:
     go on, and give the file to the person who knows the code. They also look whether each `data:` line is valid JSON.
   - The site's key was not used: MiniMax shows no calls of the site's key for this time. (`/api/status` does not tell: it counts free manga only.)
   - What the book page says that it cost is about what MiniMax shows for the owner's own key, or a little less.
8. **An iPhone or iPad.** The owner closes the tab on the computer, signs in on the phone with Safari, adds the key (each browser has its own), opens the manga of item 7 and presses "Draw this page again" on one page
   (about $0.01). It is drawn. If it says "This browser could not connect to PanelSummary", this Safari does not allow the connection: write down its version. That is no
   reason to stop.
9. In both browsers: "Remove key from this browser", if the owner does not want to go on drawing with it.

**Undo** `OWN_KEY=off` in both files, then restart the runner, then the API. The money is spent. The key is gone from the browser when the owner removes it, and for
certain when they delete it at MiniMax.

## Step 13: Open

> **NEEDS A YES. CAN'T BE UNDONE.** From now on strangers spend the site's money: as the site counts it, up to about $10.40 a day as expected, and up to
> about $13.30 in the worst case. In a month: about $310, or $400. Closing is possible at any time. Money that is spent does not come back.
> With own keys strangers spend their own money, and trust the site with that.
>
> **Ask the owner today: "May I open free pages for everybody, for up to about $13.30 a day, or $400 a month? And may people draw with their own
> keys?"** Without the first yes, stop here. Without the second, or if step 12 was not right in every point, leave `OWN_KEY=off` in item 1.

Only when all of these are true:

- [ ] Step 3 (the limits and the closed addresses in the proxy) and step 4 (the disk alert) are done.
- [ ] Step 9, item 1 (PDFs have their limit) is right.
- [ ] Step 9, item 4 (names on old books): `names`, with its `--skip`, says 0 for all three, and the owner has looked through the manga of the listed books.
- [ ] Step 9, items 7 to 11 (the feed and the reports) are right.
- [ ] Step 10 (the new key) is done.
- [ ] Step 11 (the real free manga) went well, and the owner has read it.
- [ ] For own keys: step 12 is right, and the owner has read that manga too.

**Do**

1. In the `<env file>` of the API **and** of the runner: `MAKING=open`, `FREE_DAILY_USD=10` and `OWN_KEY=open`. If a deploy script writes these files, change
   the script too: else the next deploy closes making again.
2. `sudo systemctl restart <runner service>`, then `sudo systemctl restart <api service>`

**Check**

- The loop with `/proc` of step 8 says `MAKING=open`, `FREE_DAILY_USD=10` and `OWN_KEY=open` for **both** services.
- `/api/auth/me` in a private window holds `"making":"open"`.
- The second Google account can open `/upload` and add a PDF there. In its Settings, "Model and key", it can choose between the free pages and "My own key".
- In the evening, and each day of the first week, the owner looks at `/api/status`: `free_today` shows what was spent, what is set aside, the limit
  and how many manga there were. Compare it with MiniMax once a week. Manga on own keys are not in it.
- In the first week, look once a day at the worker's memory: `systemctl status <worker service>` has a line `Memory:`. This counts the manga on own
  keys that had to wait for a place, because another one was drawn at the same time:

  ```sh
  sudo journalctl -u <runner service> --since "1 day ago" | grep "the worker is full" | grep -c minimax
  ```

  If there are many, and there is room (step 1, "Memory"): `RELAY_MAX_CONCURRENCY=4` in the files of the runner **and** of the worker. Then stop the runner, restart the
  worker, and start the runner, best when nothing is being drawn ("Close at once" says why).

**If not** Close at once (next chapter), then look for the cause.

**Undo** The next chapter.

---

# Close at once

**The full stop.** Use this one when something is wrong, or when you do not know what is wrong.

1. In the `<env file>` of the API **and** of the runner: `MAKING=owner` and `OWN_KEY=off`. If a deploy script writes these files, change the script too, right after
   item 3: **else the next deploy opens everything again.**
2. **The runner first**, because it spends: `sudo systemctl restart <runner service>`. Then `sudo systemctl restart <api service>`
3. Check with the loop of step 8: `MAKING=owner` and `OWN_KEY=off`, twice. The owner's `/api/status`: `spent_usd` does not grow any more.

What happens: nobody but the owner can add a book or start a manga. A free manga that was being drawn stops and keeps its pages. It
waits, and goes on by itself when making opens again. Up to 4 calls that were already on their way may still be paid. They come into the
day's sum when the manga goes on, or when its person stops it.

A manga on a person's own key stops too, says "PanelSummary stopped drawing with your own key." and keeps its pages. It does not go on by itself: when own keys are
open again, its person presses "Keep drawing". The key stays in their browser until they remove it.

**Own keys only.** `OWN_KEY=off` in both files (and in the deploy script), and a restart in the same order. Free manga go on. `MAKING=owner` alone does **not** do this: nobody could
start a manga on their own key any more, but those that wait or are at work would be drawn to their end.

**If a person's key may have got out** (somebody sees calls at MiniMax that they did not make, or you find a key where none may be): first `OWN_KEY=off`, as above. **This
takes no key out of a browser, and it does not end a key. Only its person can end it: tell everybody who has drawn with a key of their own to delete it at MiniMax**, and
to make a new one there. Their addresses, in mongosh:

```js
db.users.find({ _id: { $in: db.generation_jobs.distinct("started_by", { lane: "own_key" }).filter(Boolean).map(id => ObjectId(id)) } }, { email: 1 }).toArray()
```

Somebody who has removed their book since is not in this list: when in doubt, write to everybody. Tell the person who knows the code, too. Own keys stay closed until
they have found out how it happened.

**When you restart a service while people draw with their own keys** (a deploy, a change of a setting), it is they who pay for what is cut off. The API: their tabs come
back after 1 to 8 seconds; if the restart takes longer, their manga pause and "Keep drawing" goes on. The runner: a page that was being drawn is asked for
again, and its person can pay for it twice. The worker: it lets the calls at work end first, for up to 15 minutes (step 2). Meanwhile it takes no new
ones, and after two minutes without it the other manga at work fail, the free ones too. **So restart the worker when nothing is being drawn. Or stop the runner,
restart the worker, start the runner.**

**The small stop.** `FREE_DAILY_USD=0` in both files (and in the deploy script), and a restart in the same order. People can still add books, but nobody gets a free
page: the site says "Free pages are used up for today." A free manga that was being drawn ends with that sentence and keeps its pages. It
does not go on by itself: when the number is above 0 again, its person must press the button to go on.

If you cannot change the settings file, stop the runner. The second line keeps it stopped when the server starts again:

```sh
sudo systemctl stop <runner service>
sudo systemctl disable <runner service>
```

Then **at once**, in mongosh:

```js
db.generation_jobs.updateMany({ lane: "own_key", status: { $in: ["queued", "running"] } }, { $set: { cancel_requested: true } })
```

Without this line, what is under way on a person's own key (a page, the plan, the reading of the book) goes on without the runner for up to 12 minutes, on that
person's money. With it, the calls under way are cut off within 5 seconds, and no new one goes out.

Nothing is drawn any more, for the owner either. A deploy would start the runner again, so do not deploy. Later, **first** write
`MAKING=owner` and `OWN_KEY=off` into both files. Then:

```sh
sudo systemctl enable <runner service>
sudo systemctl start <runner service>
sudo systemctl restart <api service>
```

The last line matters: until its restart the API still has `MAKING=open`, and people go on starting manga. Then check with the loop of step 8:
`MAKING=owner` and `OWN_KEY=off`, twice.

# Going back to the release before

The release before knows no free pages and no daily limit. **Its runner would draw every free manga that waits or was at work, with no limit
on the money.** It also shows everybody the titles that were made from file names (they can hold a person's name), and it does not know the books that are kept when a person removes them or deletes
the account: it may delete a PDF file that such a book still needs. It knows no hidden manga either, and would show them to everybody, and so it would
the public books of members whose first page is not drawn: the site has told their makers that nobody else sees them yet.
**Manga on people's own keys.** The version that is live today (da0d9ec) knows no lanes: its runner takes an own-key job, waiting or left running, and draws it on
OUR key (2 calls each time). Going back: `OWN_KEY=off`, then wait or cancel until no job with lane own_key is queued or running, only then start the old
runner; never both runners at once.

So keep this order:

1. **Close making and own keys** (the full stop, above).
2. **Make a new backup**, as in step 5, in a new folder. The one from step 5 does not have what members have made since, and the release
   before can lose files (see above).
3. Stop the runner, then the API.
4. In mongosh, end the free manga and the ones on people's own keys that wait or were at work:

   ```js
   db.generation_jobs.updateMany({ lane: { $in: ["free", "own_key"] }, status: { $in: ["queued", "running"] } }, { $set: { status: "cancelled", cancel_requested: true } })
   db.editions.updateMany({ lane: { $in: ["free", "own_key"] }, status: { $in: ["queued", "understanding", "planning", "drawing"] } }, { $set: { status: "cancelled" } })
   ```

5. **Check, before the old runner starts:** this says `0`.

   ```js
   db.generation_jobs.countDocuments({ lane: { $in: ["free", "own_key"] }, status: { $in: ["queued", "running"] } })
   ```

6. Still before the old release starts: make the public books private whose title was made from a file name, those that the owner has hidden, and
   those of the members whose first page was never drawn.
   First note which ones are hidden: copy the output of the first line into a file in the `<backup folder>`. In mongosh:

   ```js
   db.library_books.find({ hidden_at: { $ne: null } }, { title: 1, visibility: 1, hidden_at: 1 }).toArray()
   const owners = db.users.find({ role: "owner" }).toArray().map(u => String(u._id))
   db.library_books.updateMany({ $or: [{ title_from_file: true }, { hidden_at: { $ne: null } }, { feed_at: null, owner_id: { $nin: owners } }], visibility: { $ne: "private" } }, [{ $set: { visibility: "private", hidden_for_going_back: "$$NOW" } }])
   db.library_books.countDocuments({ $or: [{ title_from_file: true }, { hidden_at: { $ne: null } }, { feed_at: null, owner_id: { $nin: owners } }], visibility: { $ne: "private" } })
   ```

   The last line must say `0`. **What this cannot do:** the maker of a hidden manga can make it public again in the release before, or remove it and
   add the PDF again. Look at the public shelf once a day, with your list. `hidden_for_going_back` is a note in each of these books, so that you find them again. Both releases leave it
   alone. A person still sees their own books of these, and the site owner sees them all. Nobody else does.
7. **Take people's keys out of their browsers.** Skip this if own keys were never open. The release before has no button that removes a key, and there a key stays in the
   browser when its person signs out: on a shared computer, too. Our Privacy page has promised otherwise. So nginx tells each browser to clear what this site keeps in
   it. In the site file, in the block for the pages (`location /`):

   ```nginx
       add_header Clear-Site-Data '"storage"' always;
   ```

   **One `add_header` line in a block switches off all that come from outside it.** If this block had none of its own, copy those of the `server { }` block (if that has
   none either, those of `http { }` in nginx's main file) into it as well. `sudo nginx -t`, and reload.
   - The key is gone at the person's next visit. So is all else that the site keeps in the browser: the choice of light or dark, the place in each manga, how the
     reader opens. As long as the line is there, they are forgotten again at every page. People stay signed in. (Tried with nginx and Chrome. A very old browser does not know the line.)
   - It does not reach a browser that does not come back. So tell the people who have drawn with a key of their own to delete it at MiniMax, if they don't use it
     for anything else ("Close at once" has the line for their addresses).
   - The line must go out again when the new release comes back: with it, no browser could keep a key.
8. The release before is still in the `<old release folder>`, with its Python packages and its screens: nothing has to be built or installed. **Point all four services
   back at it**: `sudo systemctl edit` for each, and take out the lines of step 8 (`WorkingDirectory=` and both `ExecStart=`), or set the link back. The release before does not
   know `app.serve` and would not start with it. In `systemctl show` (item 4 of the order in step 8) each `WorkingDirectory=` lies in the old folder again, and the new one is nowhere. Then restart the worker, start
   the API, then the runner, and restart the screens. The settings, the proxy and the service lines of steps 2, 3 and 7 may stay. If you took a line with
   `content-security-policy` out of nginx in step 8, put it back: these pages bring none.
9. Check `/api/health`, the public shelf (none of the books of item 6 is on it), and one manga. After item 7, `curl -sI https://<the live site>/shelf` shows
   `Clear-Site-Data: "storage"`, and every other header that it showed before.

The owner's own public books whose first page was never drawn are on the public shelf again, as they were before step 8. The feed, the saves and the
reports are gone from the screens. They stay in the database. What was set aside for a free manga that was cut off (about $0.40) stays set aside, too, until
its person goes on with it or stops it in the new release.

**Once a week, as long as the release before runs,** delete the saves and the reports of the accounts and the books that are gone. The release before
does not know them, so it leaves them behind, and the Privacy page of the new release has promised that they go too. In mongosh:

```js
const people = db.users.distinct("_id").map(String), books = db.library_books.distinct("_id").map(String)
db.saves.deleteMany({ $or: [{ user_id: { $nin: people } }, { book_id: { $nin: books } }] })
db.book_reports.deleteMany({ book_id: { $nin: books } })
```

The new indexes stay in the database. In the release before, one press then fails with an error (500): the owner's "Resume drawing", while another
manga of the same book waits or is being drawn. Nothing is lost: wait until that one is done, or stop it.

You do not need to restore the database: the release before starts on it as it is. **Restoring the backup of step 5 CAN'T BE UNDONE:** it throws
away every book, page and account since then. Do it only if the database itself is broken, with both services stopped, and only after item 2.
The PDF files first, then the database, both from the same backup:

```sh
sudo tar -C <storage folder> -xf <backup folder>/pdfs.tar --skip-old-files
mongorestore --config <backup folder>/db.yaml --nsInclude '<DB_NAME>.*' --drop <backup folder>/mongo
```

The first line puts back only the PDF files that are missing. It changes none that is there, and it prints nothing when all goes well.

**After a restore, hide again what the owner has hidden since the backup.** The backup does not know it. The API's log names each of them, for 14
days, with the word `hid` or `showed`. For each manga the last line counts:

```sh
sudo journalctl -u <api service> --since "<day of the backup>" | grep -E 'the site owner (hid|showed) a manga'
```

```js
db.library_books.updateOne({ _id: ObjectId("<the id of one that was hidden>") }, { $set: { hidden_at: new Date() } })
db.library_books.updateOne({ _id: ObjectId("<the id of one that was shown again>") }, { $set: { hidden_at: null } })
```

**Then do items 4, 5 and 6 again before any service starts.** A backup is older than those items: it brings back the free manga that
waited, and those on people's own keys, and the runner of the release before would draw them all on the site's key with no limit on the money. It brings back the public titles from file names, too.

**Then, still before any service starts, delete again what people have deleted since the backup.** It is all back: their accounts, their books and
their PDF files. The API's log names each of them by its id, for 14 days:

```sh
sudo journalctl -u <api service> --since "<day of the backup>" | grep -E 'account deleted user=|/books/[0-9a-f]+/(remove|visibility) HTTP[^ ]* 200'
```

(`200` means that it was done. A line with another number was a press that the site refused: leave that book alone.) Take the id of each account
(after `user=`) and of each book with `remove`, and write them all in the place of `<id> <id>`:

```sh
sudo systemd-run --pipe --wait --collect \
  -p EnvironmentFile=<env file> -p User=<service user> -p WorkingDirectory=<new backend folder> \
  <new python> - <id> <id> <<'EOF'
import asyncio, sys
from app import deletion
from app.db import init_db
from app.documents import LibraryBook, User

async def delete_again(one):
    if user := await User.get(one):
        return await deletion.delete_account(user)
    if book := await LibraryBook.get(one):
        return await deletion.let_go(book)
    return "is not there"

async def main():
    await init_db()
    for one in sys.argv[1:]:
        print(one, await delete_again(one))

asyncio.run(main())
EOF
```

It prints a line for each id. The second time, each line says `is not there`. A book with `visibility` in the log may have been made private since
the backup, and is public again: write `private` into it, and its person can change it back.

```js
db.library_books.updateOne({ _id: ObjectId("<its id>") }, { $set: { visibility: "private" } })
```

The free pages that people have used since the backup are forgotten: they get them once more.

**To go forward again later**, start at step 5 (own keys begin with `off` again, and step 12 comes before they open), with five differences:

- **Step 6, item 1:** for the same release the `<new release folder>` is still ready. For a newer one, make another new folder.
- **Step 6: skip item 4.** Members own books now. What "If not" says about it could give their books to the owner.
- Right before item 2 of step 8, run the three lines of "Once a week" above a last time, **while the new release does not run**.
- **In item 3 of step 8, before you restart the screens:** take the line with `Clear-Site-Data` out of nginx, with the ones that you copied beside it, `sudo nginx -t`, and reload. Then
  the `curl` line of item 9 above shows no `Clear-Site-Data`.
- After step 8, when the new release runs, make the books of item 6 above public again. In mongosh:

  ```js
  db.library_books.updateMany({ hidden_for_going_back: { $exists: true }, $expr: { $lt: ["$updated_at", "$hidden_for_going_back"] } }, { $set: { visibility: "public" } })
  db.library_books.updateMany({ hidden_for_going_back: { $exists: true } }, { $unset: { hidden_for_going_back: "" } })
  ```

  A manga that the owner had hidden is still hidden: the new release knows it. A book that its person has changed meanwhile stays as that person left it. A book that was still being read when you went back stays private,
  too; its person can make it public again.

A manga that was ended in item 4 keeps its pages, and its person can go on with it.
