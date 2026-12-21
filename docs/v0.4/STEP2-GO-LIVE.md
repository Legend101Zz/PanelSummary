# Step 2 go-live: Google sign-in and ownership

This page is for the person who runs the live server. It takes step 2 of v0.4 live: Google sign-in,
an owner for every book, and "who sees what".

Every step has a **Do**, a **Check** and an **Undo**. Do the steps in order. Do not skip one.

It names settings only. No value is in this file: not a secret, not an email address, not a server
address. Put the values in the server's environment file and nowhere else.

## Decisions already made

- `SIGNUP_MODE=open` at go-live. Anyone with a Google account can sign in and read the public manga.
  Members cannot make manga in step 2. Only the owner can. The server refuses a member's upload, so a stranger who
  signs in can read and nothing else.
- `OWNER_EMAIL` is the owner's own Google address. It goes only into the server's environment file. It is
  never written in the repository, in this page, in a ticket or in a chat.

## Read this before you start

1. **Nobody signs in before step 5.** The proxy has a write password on `/api/`. Until it is removed,
   every account request that writes (the handle dialog sends one when it is closed) makes the
   browser ask for a password. Do not tell anyone the site is open before step 5 is done.
2. **Check the live site runs a production build.** The frontend's `Dockerfile` in this repository
   starts `npm run dev`. If the live site is built from it, the site runs in development mode: slower,
   with Next's debug overlay, and with pages that must not be live. Find out how the live frontend is
   started. It must be `next build` and then `next start` (or the same thing under another name).
   Fix that first. This is a check on the live server, not a code change.
3. **There is no start-up check for production settings.** The server starts with whatever it is given,
   also with the settings of a laptop (`localhost` addresses, for example). So check the settings by
   hand, as step 3 says.
4. **The page and the API must be on the same site.** On live, one host serves the page and
   proxies `/api/` to the API. Keep it so. PDF page images are loaded as pictures, and the session
   cookie is `SameSite=Lax`. If the API had its own host name, the pictures would not load for the maker.
5. **The proxy must not cache `/api/`.** The JSON answers depend on the cookie (a guest, a member and
   the owner get different answers from the same address). Make sure there is no `proxy_cache` on
   `/api/`, in any block that applies to it.
6. **The logs hold sign-in codes.** The proxy's access log and the API's access log record the sign-in
   return address, with its one-use code and state. Keep both logs readable by the owner only
   (also the rotated and compressed ones). Do not paste log lines into tickets or chats.

## Step 1: Back up the database

**Do**

- Run `mongodump` on the whole live database (the service's `MONGODB_URL` and `DB_NAME`), not on one collection. Step 4
  does more than set owners: it can make a user row, and it drops an index. Write the dump to a folder that only the
  owner can read. Give the database address and password to `mongodump` with `--config <a file only you can read>`,
  not on the command line: a command line stays in the shell history and shows in the list of running processes.
- Record the books that have no owner yet (all of them, on a v0.3 database). Save the output:

  ```js
  db.library_books.find({ owner_id: null }, { _id: 1, title: 1, pdf_hash: 1 })
  ```

  The undo of step 4 needs these ids.

**Check**

- The dump folder holds a file for every collection the database has, `library_books` among them, and the `library_books`
  file is not empty.
- The recorded list has as many books as the shelf shows.

**Undo**

- Nothing has changed yet. Delete the dump only when step 8 is done and everything works.

## Step 2: Add the settings to the server's environment file

**Do** Add these names, each with its value, to the environment file that the API reads. They are the API's
settings: the job runner never reads them and does not need them (it has no use for the Google secret, so do not hand it
one). The migration command in step 4 needs `OWNER_EMAIL` and the database settings (`MONGODB_URL`, `DB_NAME`) and
nothing from Google.

If a deploy or ops script writes this file whole each time it runs, a line you add by hand is lost at its next run. Then
add the six new names to that script too (and make it read the secret value the same way it reads the others). After any
re-run of such a script, do the Check below again.

| Setting | What goes in it |
|---|---|
| `GOOGLE_CLIENT_ID` | The id of the Google app. |
| `GOOGLE_CLIENT_SECRET` | The secret of the Google app. Only in this file. |
| `GOOGLE_REDIRECT_URI` | The public address of the sign-in callback: the live site's address, then `/api/auth/google/callback`. The Google app must list exactly this address. |
| `WEB_ORIGIN` | The live site's address, with `https`, with no slash at the end. |
| `OWNER_EMAIL` | The owner's own Google address, exactly as Google reports it. A different spelling is a different person. |
| `SIGNUP_MODE` | `open`. |

Also check these two, which exist already:

- `CORS_ORIGINS` lists the live site's address, exactly. The API refuses a write from any other origin.
- `COOKIE_SECURE` is not set to `false`, and `API_DOCS` is not set to `true`. Their defaults are right
  for a live site (a Secure cookie; no `/docs`).

In the Google app: add the callback address to its list of redirect addresses, and add the owner's
Google account as a test user. The app stays in "Testing" until step 8.

**Check**

- The file is owned by root and has mode 600 (systemd reads it before the service starts, so the service's user need not
  read it). Or, if the service reads the file itself, only the service's user can read it. Nobody else can in either case.
  Do not loosen the mode to fix something else: a secrets file that other people can read is the fault.
- List the names only (the part before `=`, never the values): all six are there, once each.
- `DEV_SESSIONS` is not set, in this file or in the service's environment. It turns on the tool that writes a sign-in
  session without Google. It must never be on in the live server.
- `OWNER_EMAIL` is the address that the owner signs in to Google with.

**Undo** Take the new lines out of the file. Restart the service to make it forget them.

## Step 3: Deploy

**Do** Deploy the release the way the site is always deployed. Restart the API and the job runner. The
start-up builds the new index on `(owner, PDF hash)` and keeps the old one. That is safe.

**Check**

- The site answers. `/api/health` says ok.
- `/api/auth/me` (open it in a private window) says `user` is null, `signup` is `open` and `google` is true. If it says Google is not set up, the settings did not reach the API.
- The sign-in link in the sign-in dialog goes to the API's `/api/auth/google/start` on the live host, not to
  `localhost`. That tests the front end's own build setting only.
- The API's settings are the live ones. In a private window open `/api/auth/google/start`. It sends you to Google. Do not
  sign in. Read the address in the bar: its `redirect_uri` parameter must be the live callback (the live site, then
  `/api/auth/google/callback`), not `localhost`. The address bar shows it URL-encoded (`%3A` for a colon, `%2F` for a
  slash): read it with that in mind. (This route is a GET, so the write password does not stop it before step 5.)
  Close the window. A message that Google is not set up (503) means the Google settings did not reach the API.
  `WEB_ORIGIN` shows in step 6: after sign-in you must land on the live site.
- `/api/docs` answers 404.
- `/dev/components` answers 404. A production build does that. A development server shows the component gallery.
  If it shows, the site is not a production build: fix that now (see point 2 above).

**Undo** Deploy the previous release again. Before step 4 the data is still v0.3's, so v0.3 runs on it. After step 4, read the undo of step 4.

**Do step 4 now.** Do not wait. See "What a deploy without step 4 does" below.

## Step 4: Migrate the database

**Do** Run the command from the backend folder, with the service's own Python and with the service's own environment
file, so that `MONGODB_URL`, `DB_NAME` and `OWNER_EMAIL` are the ones the API uses. Without the file, the command quietly
reads a `.env` file in the folder it runs from, which may hold another database's address. A different file can send the
books to a person who is not the owner.

The main way reads the file the way the service does (systemd reads it, as root, and no shell looks at the values), and
runs as the service's user:

```sh
sudo systemd-run --pipe --wait --collect \
  -p EnvironmentFile=<env file> -p User=<service user> -p WorkingDirectory=<backend folder> \
  <service python> -m app.migrate step2
```

Use the full path for `<service python>`. If the service's unit sets other settings itself, give the same ones with more
`-p Environment=...` pieces. Do not turn on shell tracing. In the steps below, "the command" means this whole command, and
the steps add to its end (`--apply`, for the apply step).

A second way, only if your own shell may read the env file: load it in a subshell, so that nothing stays set.

```sh
( set -a; . <env file>; set +a; <service python> -m app.migrate step2 )
```

The shell reads the file as code, systemd reads it as plain text. So use this way only if no value holds a space, a
quote, a backslash, a backtick, or any of `$ ; & | ( ) < > #`. Such a character would be changed, or run, by the shell, and
the command would see other settings than the service. Run it as the service's user, not as root, so that no file owned by
root appears in the app folder.

(If the service runs in a container, run the same command inside it, or give it the same environment file.)

1. Dry run. It writes nothing. This is the command, with nothing added.

2. Read the counts:

   | Line | What to expect |
   |---|---|
   | `owner_user` | `created`. It is `exists` if the owner already signed in. Both are fine. |
   | `books_given_owner` | The number of books on the shelf (the recorded list from step 1). |
   | `books_left_public` | `1`: the sample. See below if it is `0`. |
   | `books_made_private` | The other books. |
   | `old_index_dropped` | `True`. |

   - `books_left_public: 0` is not always a stop. An empty answer to the check below means the sample was never installed
     on this database, and 0 is right. If the owner installed the sample after the deploy, the sample already has an
     owner, and 0 is right too. Check, with the sample's hash (it is the `pdf_hash` in
     `backend/samples/andersen/manifest.json`):
     `db.library_books.find({ pdf_hash: "<the sample's hash>" }, { owner_id: 1, visibility: 1 })`.
     Stop only if the sample is there and has no owner. That means the stored hash does not match the bundled manifest.
   - **All zeros** mean the wrong `DB_NAME`. Stop. The dry run has made an empty database with indexes in it
     (the dry run creates indexes). Drop that empty database, and look for the right settings.

3. Apply. This is the command with `--apply` added at its end.

   If it ends with exit code 2 and the word "lock", an earlier run was killed. Make sure no run is going, delete
   `{ _id: "step2" }` from `migration_locks`, and run it again. Running it again is safe.

**Check**

- A second `--apply` prints `owner_user: exists`, three zeros and `old_index_dropped: False`.
- `db.library_books.getIndexes()` shows `owner_id_1_pdf_hash_1` and no `pdf_hash_1`.
- The books and the owner match. Compare the owner's row and the books:

  ```js
  db.users.find({ email: "<OWNER_EMAIL, in lower case>" }, { _id: 1, role: 1 })
  db.library_books.distinct("owner_id")
  ```

  Emails are stored in lower case: write the address in lower case, or the first query finds nothing and looks as if the
  migration made no row. The first answer shows the `_id` as `ObjectId("...")`; the second gives plain text. Compare
  the 24-character hex inside the quotes. The second answer must be exactly one value, and it must be that hex. If it is
  not, the migration ran with another `OWNER_EMAIL` than the service. Undo it (below) and run it again with the right file.
- In a private window the guest shelf shows the sample. (Before the migration it showed nothing.)

**Undo** There is no undo command. By hand:

- Put the recorded ids back:

  ```js
  db.library_books.updateMany({ _id: { $in: [<the recorded ids>] } }, { $unset: { owner_id: "", visibility: "" } })
  ```

- Delete the owner's row if this run made it and it has no `google_sub` yet.
- **Last resort**, if the hand undo does not work: stop the API and the job runner, restore the whole dump of step 1
  with `mongorestore --drop` (the service's `MONGODB_URL` given with `--config <a file only you can read>`, as in step 1,
  `--nsInclude` for the database `DB_NAME`, then the dump folder), and start them again. That puts back every collection the dump holds, the old index too. It also throws away
  everything written since the dump (a new user, a new book, a session), and collections made since (`users`, `sessions`,
  `migration_locks`, `auth_flows`) stay unless the dump held them: drop those by hand. So use it only at once, before
  anyone has signed in.
- **Going back to the v0.3 code after `--apply`.** It works in step 2: every book belongs to the owner, so
  no two books share a PDF hash, and v0.3 can build its one-per-PDF index again. It stops working the moment two
  people hold one PDF (step 3 of v0.4 allows that). Then v0.3 cannot start. Remove the duplicates first.

### What a deploy without step 4 does

Nothing leaks. A book with no owner is private: only the owner sees it, and only after signing in. But:

- The guest shelf has no sample until the migration runs. The public shelf needs an owner on the book.
- A visibility switch answers "ok" but does nothing for a book with no owner.

The owner's upload of a PDF the library already holds does not fail: it matches the book with no owner and answers `cached`.
Even so, do not use the site before step 4 is done.

So: deploy, then migrate at once, before the owner uses the site and before anyone else signs in.

## Step 5: Open the API, and limit the sign-in start

**Do** In the proxy's site file for the live site:

1. Keep a copy of the file as it is now.
2. Remove the write password (`auth_basic` and its user file) from the `/api/` block.
3. Add a request limit on `/api/auth/google/start`. It is the one address a stranger can call without an
   account, and each call makes a sign-in flow. A small limit is enough. For example:

   ```nginx
   # outside the server { } block, in the http { } level (the site file is usually included there)
   limit_req_zone $binary_remote_addr zone=google_start:10m rate=10r/m;

   # inside the server { } block, before the /api/ block
   location = /api/auth/google/start {
       limit_req zone=google_start burst=5 nodelay;
       limit_req_status 429;
       proxy_pass http://<upstream>;     # no address part after <upstream>: see below
       # then the same other proxy lines (headers, timeouts) as the /api/ block
   }
   ```

   Write `proxy_pass` with **no address part**: `http://<upstream>` and nothing after it, not even a `/`. Then nginx
   passes `/api/auth/google/start` on as it is, and the API answers at that address too. Do **not** copy the
   `proxy_pass http://<upstream>/;` line of the `/api/` block, the one that strips `/api/`. In an exact-match
   location it would replace the whole address with `/`: the API would get `/?next=...` and answer 404, and
   "Continue with Google" would break. If you prefer to strip the prefix, write the full path instead:
   `proxy_pass http://<upstream>/auth/google/start;`. `<upstream>` is the same one the `/api/` block uses.

4. Check that no `proxy_cache` applies to `/api/`.
5. Test the file, then reload the proxy.

**Check**

- The proxy's own test of the file says it is fine.
- A private window opens the site and the shelf with no password prompt. Pressing "Sign in" asks for nothing but Google.
- Open `/api/auth/google/start` many times in a row: the first few redirect to Google, then it answers 429.
  **If the first one answers 404**, the `proxy_pass` line is wrong (see above). Fix that line, test the file and reload.
  Do not put the write password back: that would stop every sign-in.
- `/api/docs` still answers 404.

**Undo** Put back the copy of the site file and reload the proxy. Be aware that the write password makes every sign-in
fail again, so only do this if you also stop people from using the site.

## Step 6: The owner signs in

**Do** In a normal browser, open the site and sign in with the Google account of `OWNER_EMAIL`.

The first sign-in opens a dialog for a handle. The migration gave the owner's row the handle `reader`, so public
pages say "made by @reader" until a new handle is saved. **Pick your own handle** and press Save. "Keep it" keeps `@reader`.

**Check**

- "My shelf" shows all the old books. Each is private (a padlock), and the sample is public.
- Settings has the owner's chapters (Server status, Models for each step) and no "Delete account…" button. It says that the
  owner account can't be deleted here.
- Open `/api/auth/me`: the user's `id` equals the `_id` of the migration's owner row (the `_id` from step 4) and the role is `owner`.
- A book opens, and its page shows the controls to draw and the Keep private switch.

**Undo** Sign out in Settings. If the owner row is wrong, see the undo of step 4.

If `OWNER_EMAIL` was wrong (mistyped), do not only change the file. Step 4 gave every book to a row that has that wrong
address, and the books stay with that row. Whoever holds that address could sign in, claim the row, and then own, publish
and delete every book. Do these in order:

1. Look at the wrong row: `db.users.find({ email: "<the wrong address, in lower case>" }, { _id: 1, google_sub: 1 })`.
   If it has no `google_sub`, nobody has signed in with it: go on with item 2. If it has a `google_sub`, someone has: do
   not delete the row. Move the books by hand instead, as in "Changing a setting later" below, from the wrong row to the
   owner's own row (the one made when the owner signed in with their real account). Then go on with item 3.
2. Undo step 4: put back the recorded ids with `updateMany`, and delete the wrong row, which has no `google_sub`.
3. Change `OWNER_EMAIL` in the file to the right address.
4. Restart the API.
5. Do step 4 again: the dry run, then the apply. It finds the owner's own row (made when the owner signed in at the start of
   this step) and uses it as it is, role included. The books now belong to it. (If you moved the books by hand in item 1,
   the dry run counts none: that is right.)
6. End the sessions (`db.sessions.deleteMany({})`).
7. Sign in again, and repeat the Check of this step. The owner's stored role becomes `owner` at this sign-in.

Why this order: the owner's power is worked out on every request, from the stored role **and** the signed-in address,
which must still equal `OWNER_EMAIL`. So after the restart the old address loses the owner's power at once. The owner's
stored role only becomes `owner` at their next sign-in, so end the sessions to make that sign-in happen. Ending them before
the restart lets people sign straight back in under the old setting (see "Changing a setting later" below).

## Step 7: Check what a stranger sees

**Do**

1. Step 1 saved only book ids. Look up the edition and the job of one private book that has been drawn, in mongosh:

   ```js
   db.editions.find({ book_id: "<that book's _id, as its 24-character text>" }, { _id: 1, job_id: 1 })
   ```

   `_id` is the edition id and `job_id` is the job id. mongosh prints them as `ObjectId("...")`: use the 24-character hex
   inside the quotes. (If no old book has an edition, skip the two API checks that use them.)
2. In a private window (nobody signed in) open the site.

**Check**

- The shelf shows one stand, "Public manga", and only public books. No book that the owner made private is there.
- A private book's address (use an id from the list in step 1) shows the same screen as an address that is not there:
  the book page says "This manga is not here.", its reader says "This manga is not here." (with "Check the link, or go to
  the shelf." and a "Go to the shelf" link) and its source viewer says "This page is not here." None names the book.
- `/api/books/<a private book's id>` answers 404, and so do `/api/editions/<its edition id>` and `/api/jobs/<its job id>`
  (the ids from the lookup above).
- `/api/docs` answers 404.
- On the shelf, on the book page and the reader of a book that is **not the sample**, and on `/upload`: no button to
  make, draw or retry, and none of the words "MiniMax", "PDF page" or "Check that the backend is running". The sample is a
  book too: no button to make, draw or retry shows there either. Only two places show these words, on purpose:
  - Settings, then About: it names MiniMax to everyone (the book text and a preview of each page go to MiniMax), and it
    states the limits in PDF pages (how long a book may be).
  - The sample's "PDF page" links, which are open to everyone: in the reader's Sources drawer and the Contents of the
    sample, and in the sample section of `/welcome` (its proof lines and thumbnails, and the sentence that says how many PDF
    pages the sample has), while the sample is public.

  These two are not leaks. A guest who sees the words anywhere else has found a leak.
- The sign-in dialog opens and "Continue with Google" goes to Google.

**Undo** If a private book shows to the private window, stop the leak first, then look for the cause.

1. **Block the whole site in the proxy, reads too.** In the site file, put an access block on the whole `server { }` block:
   a password (`auth_basic` with its user file) that applies to every `location` in it (`/`, `/api/` and any other address
   the block serves), for every method, not only for writes. Test the file and reload.
   Check in the private window that you now get the password prompt. Changing `SIGNUP_MODE` does **not** stop this:
   it only decides who may sign in, and a guest sees the same as before. Setting the book private again does not help
   either if the cause is a proxy cache or a code fault.
2. Do **not** answer with "deploy the previous release". The v0.3 code has no private books, so it shows every book to
   everyone. That is worse.
3. Find the cause: is the migration done (step 4 check)? Is a `proxy_cache` applied to `/api/` (step 5, item 4)? Is the
   running API the new release? Fix it, then repeat the checks of this step. The private window now asks for the proxy password first: enter it, and
   still check as a guest (do not sign in). Take the block off only when they all pass.

## Step 8: Put the Google app "In production"

**Do** Only because `SIGNUP_MODE=open`. In the Google app's consent screen, change "Testing" to "In production".
Until then only the listed test users can sign in. This step comes last because the delete-account button and the
access checks must be live before a stranger can sign in. They are, in this release.

**Check** Sign in from a second Google account in a private window. It sees "Public manga", no making controls and
a "Delete account…" in Settings, and nothing of the owner's private books. (Delete that account again from
Settings if it is only a test.)

**Undo** Set the app back to "Testing". Only the listed test users can then sign in. If strangers must be
shut out at once, also set `SIGNUP_MODE=owner` in the file, restart the API, check, and only then end the sessions (see
"Changing a setting later" below). Settings are read once, when the API starts: until it restarts, the old value stays in force.

## Changing a setting later

**A setting is read once, when the process starts.** Changing the file does nothing until the API restarts. (The job runner
does not read `SIGNUP_MODE` or `OWNER_EMAIL`; if the service starts both as one unit, restart the unit.)
So, for any change of `SIGNUP_MODE` or `OWNER_EMAIL`, always in this order:

1. Change the file. If a deploy or ops script writes that file, change the script too, or its next run puts the old value
   back. After any re-run of such a script, repeat the Check of step 2: all six names are there, once each.
2. Restart the API.
3. Check `/api/auth/me` in a private window: `signup` shows the new value.
4. Only then end the sessions. In mongosh: `db.sessions.deleteMany({})`. Everybody signs in again.
5. For a new `OWNER_EMAIL` only: now sign in as the new owner, in a fresh window. `/api/auth/me` says the role is `owner`.
   Do this after step 4, not before: a person who was already signed in keeps the role they had when they signed in
   until their next sign-in, so a check made earlier can show the wrong answer.

If you end the sessions before the restart, anyone who was just signed out can sign straight back in under the old setting.

- **`OWNER_EMAIL` changes.** The owner's power is worked out on every request: the stored role must be `owner` **and** the
  signed-in address must still equal `OWNER_EMAIL`. So after the restart the old owner loses the owner's power at once, even
  with a live session. Ending all sessions is still needed, for another reason: the new owner's stored role becomes `owner`
  only at their next sign-in. Do the steps in the order above.
  **The books do not move.** They stay with the old owner's row, so the new owner's shelf is empty (the new owner can
  still open and edit them, but they are not "theirs"), and the sample stops being the sample. After the new owner has signed
  in (item 5 above), move the books by hand, **first**: before the new owner installs the sample or adds a PDF. Look up the
  two ids (use the 24-character hex inside `ObjectId("...")`):

  ```js
  db.users.find({ email: "<the old address, in lower case>" }, { _id: 1 })
  db.users.find({ email: "<the new address, in lower case>" }, { _id: 1 })
  ```

  **Before the move, look for books that cannot move.** An owner may hold one copy of each PDF (a unique index on
  `owner_id` and `pdf_hash`). If the new owner already holds a copy of a PDF that the old row also holds, a plain move stops
  at that book, and Mongo does not undo the books it had already moved. Find those books first. Run the find and the move
  **in the same mongosh session**: the move needs the list `mine` that the find makes. (`var` lets you paste the block
  again in the same session.)

  ```js
  var mine = db.library_books.distinct("pdf_hash", { owner_id: "<the new row's hex id>" })
  db.library_books.find({ owner_id: "<the old row's hex id>", pdf_hash: { $in: mine } }, { title: 1 })
  ```

  - **If the find prints nothing**, no book collides. Paste this to move every book:

    ```js
    db.library_books.updateMany({ owner_id: "<the old row's hex id>" }, { $set: { owner_id: "<the new row's hex id>" } })
    ```

  - **If the find prints books**, those books stay with the old row. Paste this instead, in the same session, to move all the
    others:

    ```js
    db.library_books.updateMany({ owner_id: "<the old row's hex id>", pdf_hash: { $nin: mine } }, { $set: { owner_id: "<the new row's hex id>" } })
    ```

    If mongosh says `mine` is not defined, you are in a new session: paste the two lines of the find again, then this block.

  **Check**

  - The answer of `updateMany` shows `modifiedCount`. Read it like this:
    - No book collided: `modifiedCount` more than `0` is right. `0` means nothing moved: the old id is mistyped, or it is
      wrapped in `ObjectId("...")`, or the old row held no books. `owner_id` is stored as plain text, so write the bare
      24-character hex in quotes.
    - Some books collided: `modifiedCount` is the number of the old row's books minus the ones the find printed. `0` is
      right only when the find printed every book of the old row. Otherwise it means the same mistakes as above.
  - `db.library_books.countDocuments({ owner_id: "<the old row's hex id>" })` shows `0`. If the find above printed books,
    it shows exactly that many instead.
  - In a signed-in window of the new owner, "My shelf" shows the books.

  **Do not delete the old account until its shelf is empty.** If it still owns books (the ones that could not move), its
  deletion takes them with it. The server refuses to delete an account that still owns the installed sample, but not one
  that owns only other books.
- **`SIGNUP_MODE` goes from `open` to `owner`.** The same order. Ending the sessions removes the members' sessions too;
  members who stay signed in keep their sessions otherwise.
- **`OWNER_EMAIL` must always be the exact address Google reports.** Check it again whenever the owner moves to another account.
- **Run the migration with the service's own environment file.** If its `OWNER_EMAIL` differs from the API's, the books go to
  a row that is not the site owner. Then nobody but that row can edit them, and the sample stops being the sample.
- Do not start the `live-journey` workflow on `release/v0.4` unless you mean to spend money. It signs the sample owner in itself
  (with the dev session tool, on its own throwaway database), so it needs nothing from this release being live, and it
  makes real MiniMax calls. It triggers only on a manual start or on the `run-live` label of a pull request from this repository.
