# Step 3 go-live: members make manga

This page is for the person who runs the live server. It takes step 3 of v0.4 live: every signed-in person can add books
and gets free pages, paid by the site.

Follow it from top to bottom. Every step has a **Do**, a **Check**, an **If not** and an **Undo**. Do one step, check it, then
go on. If a Check fails and "If not" does not help, stop there. Until step 11 nobody but the owner can make manga, as before.

Three marks:

- **LOOK**: this page cannot know how the live server is set up. It says what to look for.
- **CAN'T BE UNDONE**: read the step twice.
- **NEEDS A YES**: the owner of the site must say yes first, on that day. Steps 11 and 12 have this mark. They spend money.

Step 2 must be live first ([`STEP2-GO-LIVE.md`](STEP2-GO-LIVE.md)). This page holds no value: no secret, no email address, no
server address.

## The words in <angle brackets>

Find these before you start and write them down for yourself. Not in this file.

| Word | What it is | How to find it |
|---|---|---|
| `<api service>`, `<runner service>`, `<worker service>` | The three background services: the API, the job runner, the agent worker | `systemctl list-units --type=service` |
| `<env file>` | The settings file of a service. **The API and the runner may have two different files.** | `systemctl cat <api service>`, then the same for the runner: the line `EnvironmentFile=` |
| `<service user>`, `<service python>` | As in step 2 | the lines `User=` and `ExecStart=` in the same output |
| `<new backend folder>` | The folder `backend` of the new release on the server | step 6, item 1 |
| `<storage folder>` | The value of `STORAGE_DIR`. It holds `pdfs` and `cache` | in the `<env file>`. If it is not there: the folder `storage` beside the `backend` that runs now |
| `<backup folder>` | A new folder on a disk with room, that only you can read (`chmod 700`) | you make it |
| `<nightly backups>` | The folder that the nightly backups go to | the script that makes them: `systemctl list-timers`, or `sudo crontab -l` |
| `<upstream>` | The API's address in the proxy, as in step 2 | the site file of nginx |

LOOK: if the services run in containers and not under systemd, the commands with `systemctl` do not fit. The things to check
are the same.

**The command.** Three steps run a small program of the new release. It is always this, with one word at the end:

```sh
sudo systemd-run --pipe --wait --collect \
  -p EnvironmentFile=<env file> -p User=<service user> -p WorkingDirectory=<new backend folder> \
  <service python> -m app.migrate <one word>
```

Use the API's `<env file>`. Without it, the program may read another database.

**In mongosh** means: a mongosh window on the live database, opened the way you did it for step 2. First type `db.getName()`: it must
answer with the service's `DB_NAME`. Any other name is the wrong database.

## The settings

All have a default in the code. Write only `MAKING` and `FREE_DAILY_USD` into the files, and another one only if you want
another number. A setting is read once, when a service starts. After a change, restart the services in the third column.

| Setting | Default | Who reads it | What it does |
|---|---|---|---|
| `MAKING` | `owner` | **API and runner** | `owner`: only the owner adds books and draws. `open`: every signed-in person. No other word and no capital letter: the service would not start. |
| `FREE_DAILY_USD` | `10` | **API and runner** | What all free manga together may cost in one day (UTC). `0` stops free drawing. |
| `FREE_PAGES_PER_ACCOUNT` | `10` | **API and runner** | Free pages of one account, for life. |
| `FREE_RUNS_PER_DAY` | `1` | API | Free manga that a person may start in a day. **Leave it at 1**: the sentence on the screen says "one". To stop free drawing use `FREE_DAILY_USD=0`. |
| `FREE_GOES_ON_PER_DAY` | `5` | API | How often a person may go on with a stopped manga, or have a page drawn again, in a day. |
| `UPLOADS_PER_DAY` | `5` | API | Books that a person may add in a day. The owner has no limit. |
| `MIN_FREE_DISK_GB` | `5` | API | With less free disk than this, uploads are refused. Page pictures of books are no longer saved below twice this number. |
| `AGENT_MAX_CONCURRENCY` | `4` | **agent worker only** | How many calls to MiniMax run at once, for everybody together. **Leave it at 4**: the numbers in "What a day can cost" count on it. |

**`MAKING`, `FREE_DAILY_USD` and `FREE_PAGES_PER_ACCOUNT` must be the same in the API and in the runner.** If only the API is
open, people start manga that nobody draws. If only the runner is open, it goes on spending while the site says "closed".

The runner has fixed places: 2 for the owner's manga, 2 for reading PDFs, 2 for manga on a person's own key, 1 for free manga. A
free manga starts only when the owner has none waiting or at work. The places are counted in one runner, so run **one** runner.

## What a day can cost

| Case | One day | How it is counted |
|---|---|---|
| Nobody makes anything | $0 | |
| The day is used up, as expected | about $10.40 | $10, and up to 4 pages that were already being drawn |
| The worst case | about $13.30 | $10, and 4 pages that each reach their own limit of $0.80 |

- These are estimates at MiniMax's list prices. MiniMax's bill decides. Set a limit there too, if MiniMax offers one.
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
systemctl show <api service> <runner service> -p Id -p OOMPolicy -p KillMode -p MemoryMax -p SystemCallFilter -p TimeoutStopUSec
pgrep -af "app.main:app|app.runner"
pgrep -af multiprocessing.spawn
df -h <storage folder>
findmnt -T /tmp -o TARGET,FSTYPE
sudo nginx -T 2>/dev/null | grep -nE "client_body_temp_path|proxy_request_buffering|proxy_cache"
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
| `OOMPolicy` | `continue` | Step 2 below. `stop` is what it says when nobody has set it. |
| `MemoryMax` | `infinity` (also when nobody has set it) | A number: step 2 below. |
| `SystemCallFilter` | Empty, or only `~`. Both mean that there is no filter. | Names of system calls, with or without a `~` before them: step 2 below. |
| `TimeoutStopUSec` | `1min 30s` or more, or `infinity`. Most systems say `1min 30s` when nobody has set it, some say `45s`. | Step 2 below. A stop of the API can take 60 seconds, when a browser has gone silent in the middle of an upload. |
| `df` | More than 15 GB available | Make room first, or give the storage a larger disk. |
| `findmnt` | Any word but `tmpfs` | `tmpfs` means that `/tmp` is in memory. A large upload would fill the memory. Step 2 below. |
| nginx: `proxy_request_buffering` | Not in the output, or `on` | Take the line with `off` out in step 3. |
| nginx: `proxy_cache` | Not in the output for `/api/`, or `off` | Take it out in step 3. |
| nginx: the temporary folder (`client_body_temp_path`; without that line, the last command shows it; if that prints nothing either, it is `client_body_temp` in the folder that `nginx -V` names after `--prefix=`) | On a disk with a few GB free: `df -h <that folder>`, and not `tmpfs` | Set `client_body_temp_path` to a folder on such a disk in step 3. |

**Undo** Nothing has changed.

## Step 2: The services

The new release opens PDFs in a process of their own, one for the API and one for the runner. Each may use up to 1500 MB of memory.
A PDF that needs more is refused, and the service must go on.

**Do** First keep a copy: `systemctl cat <api service> <runner service> > <backup folder>/services-before.txt`

Then `sudo systemctl edit <api service>`. Write these two lines and save. Then do the same with `<runner service>`.

```ini
[Service]
OOMPolicy=continue
```

Add another line under them **only if step 1 showed that this service needs it**:

| Step 1 showed | Add this line |
|---|---|
| `MemoryMax` was a number | `MemoryMax=` and that number plus 1572864000 |
| `SystemCallFilter` showed names of system calls | `SystemCallFilter=@resources`. **Never add this line where it was empty or only `~`**: it would forbid nearly everything, and the service would not start. |
| `KillMode` was another word | `KillMode=control-group` |
| `TimeoutStopUSec` was under 1min 30s | `TimeoutStopSec=90` |
| `/tmp` was `tmpfs` (only for the API) | `Environment=TMPDIR=` and a folder on the disk. Make the folder first. It must belong to `<service user>`. |

Restart both, the runner first: `sudo systemctl restart <runner service>`, then `sudo systemctl restart <api service>`. Do it when
no manga of the owner is being drawn.

**Check**

- The `systemctl show` line of step 1 shows the new values, for **both** services.
- `systemctl is-active <api service> <runner service>` says `active` twice.
- `/api/health` on the live site says ok.

**If not** Read `sudo journalctl -u <the service> -n 50`. Take out the line you added last, and restart.

**Undo** Run `sudo systemctl edit <the service>` again, take your lines out, save, and restart. Your copy shows how it was.

## Step 3: The proxy

Four things: a limit for every address that writes, a limit on requests that are open at once, the size of a request, and two
lines that ask the API not to hang up right after its answer (`proxy_http_version` and `Connection`). Without those two, 2 of 100
early refusals of an upload reached the browser as a broken 502: the API had hung up while nginx was still sending.

**LOOK first: whose address does nginx see?** Run `sudo tail -n 50 <the access log of the site>`. The first word of each line is an
address. Different visitors must have different ones. If all lines have the same address, or only addresses of a service in
front of your server, **do not go on with this step**: the limits would count all visitors as one person. The real address must
be set up first (nginx's `real_ip_header` and `set_real_ip_from`).

**Do**

1. Keep a copy of the site file: `sudo cp <site file> <backup folder>/site-before.conf`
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

5. Test the file: `sudo nginx -t`. Only if it says `test is successful`: `sudo systemctl reload nginx`

What the numbers mean: one address may write 20 times at once, and then once every 2 seconds. Uploading, saving, starting a
manga and reporting are writes. No person comes near that. Reading is not counted. One address may have 4 uploads open at once and,
counted apart, 100 other requests. 62 MB is just above the largest upload that the API
takes (a PDF of 60 MB and 1 MB for the form). Every other request may have 64 KB; the API itself refuses more.

**Check**

- From your own computer, 30 writes in a row. They change nothing, because the API refuses them:

  ```sh
  for i in $(seq 30); do curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<the live site>/api/auth/signout; done | sort | uniq -c
  ```

  About 21 times `403`, and about 9 times `429`. Wait a minute before you go on: your own address is slowed down now.
- The same with reading: put `-X GET` for `-X POST` and `/api/health` for `/api/auth/signout`. 30 times `200`.
- The owner signs in and adds a PDF of a few MB. It works.
- The Checks of step 5 in `STEP2-GO-LIVE.md` still pass.

**If not**

- No `429` at all: the lines are in another `server { }` block than the live one.
- An upload on the site answers 413 or 404: the block for uploads is not used, its `client_max_body_size` line is missing, or its
  `proxy_pass` line does not end with `/upload`.
- Anything else that worked before and does not now: do the Undo, and look at the two blocks in peace.

**Undo** `sudo cp <backup folder>/site-before.conf <site file>`, then `sudo nginx -t`, then reload.

Good to know: nginx takes in a whole upload before it asks the API. So a person whose upload is refused hears it only after the
whole file was sent. That is how it is meant. It was tried with nginx 1.27 and with curl, not with Safari.

## Step 4: An alert for the disk

**Do** LOOK: is there an alert already (from the host of the server, or a monitor)? Set it to go off when `<storage folder>` has
**less than 15 GB** free. If there is none, set one up. Until then look once a week: `df -h <storage folder>`.

Why 15: under 10 GB, page pictures of books are drawn again each time, and the site gets slower. Under 5 GB, uploads are refused.

**Check** The alert reaches a person: let it send a test.

**If not** Do not open making (step 12) without an alert or a person who looks.

**Undo** Not needed.

Good to know: the folder `<storage folder>/cache` holds only page pictures. It may be emptied at any time; they are drawn again.
**Never empty `<storage folder>/pdfs`.**

---

# Part 2: The release

Steps 5 to 9 belong to one sitting. Plan two hours. From step 5 to the end of step 8 nobody adds a book or starts a manga (only
the owner could).

**Before you begin:** look at the date of the Privacy page in the new release. It is `PRIVACY_UPDATED` in `frontend/lib/words.ts`. It must be
today. If it is not, have it changed first: the screens are built with it.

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

**Undo** Nothing has changed. Keep the backup until two weeks after step 8, also when step 12 comes later: the Privacy page names that time. Then
delete it: it holds secrets and people's data.

## Step 6: Count what stands in the way

The new release allows one open manga for each book. If the database holds two, neither the API nor the runner starts.
So count **before** the new release starts.

**Do**

1. Put the code of the new release on the server **in a folder of its own, beside the one that runs**. Do not copy it over the running
   one: if a service restarted by itself, it would start the new code too early. Start nothing from it. Its folder `backend` is the
   `<new backend folder>`. The `<service python>` of the running release is good enough for the commands of this step.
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

- `books: 0`: it is the wrong database, and the zeros of `step3` mean nothing. Look at the `<env file>` in the command.
- `There is no folder ...`, or `pdf_files: 0`: `STORAGE_DIR` is not in the `<env file>`, or names another folder. The default is the folder `storage` beside `backend`, so a release
  in a new folder would not find its PDFs. Write the full path of the live `<storage folder>` into the file, for the API **and** the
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

**Undo** Nothing to undo. A manga that was stopped keeps its pages.

## Step 7: Write the settings, with making closed

**Do** Write these two lines into the `<env file>` of the API **and** into the one of the runner. If both read the same file, write them
once.

```
MAKING=owner
FREE_DAILY_USD=10
```

If a deploy script writes this file, change the script too.

**Check** For each file: `sudo grep -cE '^(MAKING|FREE_DAILY_USD)=' <env file>` says `2`.

**If not** A higher number: a line is there twice. Take one out.

**Undo** Take the two lines out. The release that runs now does not know them.

## Step 8: Deploy

**The server and the screens go live together.** Never leave one of them on the old release overnight.

**The feed.** The new release shows people only the manga that stand in the feed. The books from before get their place by a command, item 2
below. Without it guests find none of the old manga until the new runner has started, and the welcome page has no sample.

**Do**

1. In mongosh, `db.generation_jobs.countDocuments({ status: { $in: ["queued", "running"] } })` says `0`. If not, wait until the manga is done.
2. Put the old manga in the feed, **while the old release still runs**: the command of step 6, with two words at the end: `step3 --apply`. It
   prints the five numbers of step 6 again. The old release does not know the feed, so nothing changes for anybody yet.
3. Deploy the way the site is always deployed. This is the order that matters:
   1. Stop the runner, then the API. The API can take 60 seconds to stop.
   2. Put the new code in place. Install the Python packages again (`backend/requirements.txt` has changed). Build the screens.
   3. Restart the agent worker (it still runs), then start the API. Wait until `/api/health` says ok. The first time
      it takes 1 or 2 seconds longer: the API builds two new indexes (`feed_order` and `drawn_pages`) before it answers.
   4. Start the runner. Restart the screens (they still run, too).
4. The same command once more, with `step3 --apply`: for a manga that the old release drew after item 2. (The new runner does the same
   at each start. So this is only to be sure.)

**Check**

- `/api/health` says ok.
- The command of item 2 printed five numbers and not `Nothing was written`. The one of item 4 says `books_put_in_feed: 0`, or a small number if
  the old release drew something meanwhile.
- In a private window, `/api/auth/me` holds `"making":"owner"`.
- The log of the runner (`sudo journalctl -u <runner service> -n 50`) has a line `job runner ... started`.
- **Both services have the settings.** This prints two lines for each service, `MAKING=owner` and `FREE_DAILY_USD=10`:

  ```sh
  for s in <api service> <runner service>; do
    echo "$s"
    sudo cat /proc/$(systemctl show -p MainPID --value $s)/environ | tr '\0' '\n' | grep -E '^(MAKING|FREE_DAILY_USD)='
  done
  ```

- **The worker makes at most 4 calls at once.** This prints nothing (then it is the default, 4) or `AGENT_MAX_CONCURRENCY=4`:

  ```sh
  sudo cat /proc/$(systemctl show -p MainPID --value <worker service>)/environ | tr '\0' '\n' | grep '^AGENT_MAX_CONCURRENCY='
  ```

- The owner is signed in and opens `/api/status`. It says `"running":true` for the runner, `"key_set":true` for the worker, and
  `"cap_usd":10.0` in `free_today`.

**If not**

- The API or the runner does not start, and its log says `The database holds rows that a new unique index does not allow`: go back to
  step 6: run `step3`, and do what "If not" says there, by hand.
- The command says `Nothing was written. Both of these must be 0 first`: step 6 again, "If not". Do not deploy before it is right.
- The log says `No module named 'python_multipart'`: the Python packages were not installed again (item 2 of the order above).
- The log says `validation error for Settings`: the line under it names the setting with the wrong value.
- A service prints no `MAKING` line: it reads another file than you think (`systemctl cat`). A file `.env` in its folder counts for the
  service, but does not show here: move the two lines into the `<env file>`.
- `/proc/0/environ: No such file or directory`: that service does not run.
- The worker prints another number than 4: take the line out of its settings file, and restart it. A higher number costs more in a day than
  this page says.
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
4. **Titles of old books.** A title that was made from a file name can hold a person's name. New books do not show such a title to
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
6. **The times that the Privacy page names.** If one of them is not so, put it right before step 12:
   - Logs stay for 14 days: `sudo journalctl -o short-iso | head -n 2` shows no day before that, and `sudo find /var/log/nginx -type f -mtime +14` prints
     nothing. If not: `MaxRetentionSec=14day` in `/etc/systemd/journald.conf`, `daily` and `rotate 14` in `/etc/logrotate.d/nginx`.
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

**Undo** Nothing to undo.

> **[PLACE FOR 3d, A PERSON'S OWN KEY. To be filled in with that part.]** Its settings and its checks. In this version of the code a manga
> on a person's own key is not possible: such a job ends with "This is not open yet."

**How a manga is hidden.** Anyone can report a manga, signed in or not ("More about this manga", beside Save). The owner sees the reports in
Settings, "Reports", and presses "Hide this manga" there: then only its maker and the owner see it. "Show it again" undoes it.

- The site does not write to the owner when a report comes. So the owner looks there, once a day in the first weeks.
- A manga that nobody has reported is hidden the same way: the owner reports it, and then hides it.
- If the maker removes a hidden manga and adds the same PDF again, the new one is hidden from the start. It is not in "Reports". To show it, the
  owner opens it in the reader (its maker can send the address), reports it, and presses "Show it again" in Settings.
- Nothing in the app limits how often somebody reports. The limit is the one on writes in the proxy (step 3), so that step must be done.

**You may stop here** for a day or longer. Everything is live, and making is closed.

---

# Part 3: Open making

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

> **NEEDS A YES. CAN'T BE UNDONE.** It costs real money: about $0.30 to $0.70 for one manga, and with the limit below at
> most about $4.30 for the whole test. The text of the book goes to MiniMax.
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
3. Run the loop with `/proc` of step 8. Both services must say `MAKING=open` and `FREE_DAILY_USD=1`.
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
- `spent_usd` fits what MiniMax itself shows for this hour. If MiniMax shows much more, do not open.

**If not**

- "Free pages are used up for today." right at the start: somebody else has used the $1. Close (item 7), and try again on another day.
- The manga stops or fails, or pages are missing: close (item 7). **Do not open making.** Tell the person who knows the code, with the
  lines of the runner's log. A second try costs money again, so it needs a new yes. An account can start one free manga a day.
- The manga waits and nothing happens: the runner still has `MAKING=owner`, or a manga of the owner is at work.

**Undo** The money is spent. The account can remove the book. MiniMax has had its text.

## Step 12: Open

> **NEEDS A YES. CAN'T BE UNDONE.** From now on strangers spend the site's money: up to about $10.40 a day as expected, and up to about $13.30 in
> the worst case. In a month: about $310, or $400. Closing is possible at any time. Money that is spent does not come back.
>
> **Ask the owner today: "May I open free pages for everybody, for up to about $13.30 a day, or $400 a month?"** Without a yes, stop here.

Only when all of these are true:

- [ ] Step 3 (the limits in the proxy) and step 4 (the disk alert) are done.
- [ ] Step 9, item 1 (PDFs have their limit) is right.
- [ ] Step 10 (the new key) is done.
- [ ] Step 11 (the real free manga) went well, and the owner has read it.
- [ ] Step 9, items 7 to 11 (the feed and the reports) are right.
- [ ] The place for the own key above is filled in and done, or the owner has said that it comes later.

**Do**

1. In the `<env file>` of the API **and** of the runner: `MAKING=open` and `FREE_DAILY_USD=10`. If a deploy script writes these files, change
   the script too: else the next deploy closes making again.
2. `sudo systemctl restart <runner service>`, then `sudo systemctl restart <api service>`

**Check**

- The loop with `/proc` of step 8 says `MAKING=open` and `FREE_DAILY_USD=10` for **both** services.
- `/api/auth/me` in a private window holds `"making":"open"`.
- The second Google account can open `/upload` and add a PDF there.
- In the evening, and each day of the first week, the owner looks at `/api/status`: `free_today` shows what was spent, what is set aside, the limit
  and how many manga there were. Compare it with MiniMax once a week.

**If not** Close at once (next chapter), then look for the cause.

**Undo** The next chapter.

---

# Close making at once

**The full stop.** Use this one when something is wrong.

1. In the `<env file>` of the API **and** of the runner: `MAKING=owner`. If a deploy script writes these files, change the script too, right after
   item 3: **else the next deploy opens making again.**
2. **The runner first**, because it spends: `sudo systemctl restart <runner service>`. Then `sudo systemctl restart <api service>`
3. Check with the loop of step 8: `MAKING=owner` twice. The owner's `/api/status`: `spent_usd` does not grow any more.

What happens: nobody but the owner can add a book or start a manga. A free manga that was being drawn stops and keeps its pages. It
waits, and goes on by itself when making opens again. Up to 4 calls that were already on their way may still be paid. They come into the
day's sum when the manga goes on, or when its person stops it.

**The small stop.** `FREE_DAILY_USD=0` in both files (and in the deploy script), and a restart in the same order. People can still add books, but nobody gets a free
page: the site says "Free pages are used up for today." A free manga that was being drawn ends with that sentence and keeps its pages. It
does not go on by itself: when the number is above 0 again, its person must press the button to go on.

If you cannot change the settings file, stop the runner. The second line keeps it stopped when the server starts again:

```sh
sudo systemctl stop <runner service>
sudo systemctl disable <runner service>
```

Nothing is drawn any more, for the owner either. A deploy would start the runner again, so do not deploy. Later, **first** write
`MAKING=owner` into both files. Then:

```sh
sudo systemctl enable <runner service>
sudo systemctl start <runner service>
sudo systemctl restart <api service>
```

The last line matters: until its restart the API still has `MAKING=open`, and people go on starting manga. Then check with the loop of step 8:
`MAKING=owner` twice.

# Going back to the release before

The release before knows no free pages and no daily limit. **Its runner would draw every free manga that waits or was at work, with no limit
on the money.** It also shows everybody the titles that were made from file names (they can hold a person's name), and it does not know the books that are kept when a person removes them or deletes
the account: it may delete a PDF file that such a book still needs. It knows no hidden manga either, and would show them to everybody, and so it would
the public books of members whose first page is not drawn: the site has told their makers that nobody else sees them yet.
So keep this order:

1. **Close making** (the full stop, above).
2. **Make a new backup**, as in step 5, in a new folder. The one from step 5 does not have what members have made since, and the release
   before can lose files (see above).
3. Stop the runner, then the API.
4. In mongosh, end the free manga that wait or were at work:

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
7. Deploy the release before, with its own Python packages, the server and the screens together. Start the API, then the runner.
   The settings, the proxy and the service lines of steps 2, 3 and 7 may stay.
8. Check `/api/health`, the public shelf (none of the books of item 6 is on it), and one manga.

The owner's own public books whose first page was never drawn are on the public shelf again, as they were before step 8. The feed, the saves and the
reports are gone from the screens. They stay in the database.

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
waited, and the runner of the release before would draw them with no limit on the money. It brings back the public titles from file names, too.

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
  <service python> - <id> <id> <<'EOF'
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

**To go forward again later**, start at step 5, with three differences:

- **Step 6: skip item 4.** Members own books now. What "If not" says about it could give their books to the owner.
- Right before item 2 of step 8, run the three lines of "Once a week" above a last time, **while the new release does not run**.

- After step 8, when the new release runs, make the books of item 6 above public again. In mongosh:

  ```js
  db.library_books.updateMany({ hidden_for_going_back: { $exists: true }, $expr: { $lt: ["$updated_at", "$hidden_for_going_back"] } }, { $set: { visibility: "public" } })
  db.library_books.updateMany({ hidden_for_going_back: { $exists: true } }, { $unset: { hidden_for_going_back: "" } })
  ```

  A manga that the owner had hidden is still hidden: the new release knows it. A book that its person has changed meanwhile stays as that person left it. A book that was still being read when you went back stays private,
  too; its person can make it public again.

A manga that was ended in item 4 keeps its pages, and its person can go on with it.
