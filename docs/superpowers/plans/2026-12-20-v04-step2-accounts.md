# v0.4 Step 2: Accounts and Ownership Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People sign in with Google, every book has an owner and is public or private, and every server route checks who is asking.

**Architecture:** The FastAPI backend runs the Google sign-in (authorization code + PKCE), keeps sessions in MongoDB behind one HttpOnly cookie, and reaches books, editions and jobs only through one access module that every route calls. The Next.js frontend loads "who am I" once on the client and shows or hides controls from that answer. Until step 3 brings free pages and own keys, only the site owner can make manga; a setting decides whether other people can sign in yet.

**Tech Stack:** Python 3.12, FastAPI 0.115, Beanie 1.27 / MongoDB, httpx (already a dependency; no new Python package), pytest. Next.js 15.5 App Router, React 19, CSS Modules, vitest, playwright-core with the system Chrome for look scripts.

**Spec:** `docs/superpowers/specs/2026-12-18-v04-manga-site-design.md` (sections 3, 4, 6.2, 6.3, 6.5, 7; changes C3, C6, C7). The step-1 plan `docs/superpowers/plans/2026-12-18-v04-step1-look.md` holds the look rules this step keeps.

## Global Constraints

- All work goes to the branch `release/v0.4` through pull requests. Never push to, merge into or open a pull request into `main`: `main` deploys to the live site.
- Commits: author `Legend101Zz <96632943+Legend101Zz@users.noreply.github.com>`. No `Co-Authored-By` line and no AI attribution anywhere (commit messages, pull requests, code comments).
- The repository is public. No secret, no real email address, no real person's name, no absolute machine path. Test people are `Sample Owner` (`owner@example.test`, handle `sample_owner`) and `Sample Reader` (`reader@example.test`, handle `sample`).
- Secrets and private values reach the backend only as settings (environment): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OWNER_EMAIL`. Never print or log them. Log lines about people carry the user id only: no email, no name, no token, no Google code.
- No email or real name ever appears in a URL, a page title or a link preview. People are shown by handle.
- No new Python dependency. Frontend: no new runtime dependency.
- Never change the page art, the renderer (`packages/manga-render`), the goals or the prompts. `apps/` and `packages/` are untouched in this step.
- Steps 1 and 2 make no real model call. Never press a paid button against a stack that can reach MiniMax; never run `scripts/acceptance/*`. Look scripts run on the fixture stack (`PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`) and abort every non-GET request in the browser.
- The live site is production: never sign in there, never test against it. Nothing in this plan touches the server; going live is the runbook of Task 16, run with the owner.
- Test hooks that must keep working, in the maker's (owner's) view: exactly one button containing "Generate manga" on the book page; a "Retry failed pages" button; `input[type=file]` on `/upload`; the text "could not be drawn"; the "Sources" button and `#source-drawer` in the reader; URLs `/upload`, `/books/{id}`, `/books/{id}/read?edition=&page=`.
- Look rules (step 1): tokens `--app-*` only; orange for the one main action of a screen; focus ring `3px solid var(--app-focus)` offset 3px; targets at least 44 px; sentences at least 16 px, labels at least 14 px; light and dark; checked at 390 px and 1440 px. Paid buttons are `PaidButton` with an `again` line. Words live in `frontend/lib/words.ts`.
- Plain words on screen: short sentences, everyday words, no jargon. Copy quoted in this plan is exact.
- A person who may not see a private book gets 404, never 403 (design 6.3). A control a person cannot use is not shown.
- Feature flags (`frontend/lib/features.ts`): `accounts` becomes `true` in Task 5; `feed` and `share` stay `false`.

## Decisions this plan carries (full reasoning: scratch `step2/decisions.md`)

- `SIGNUP_MODE=owner` (default): only the Google account whose verified email equals `OWNER_EMAIL` can sign in. `SIGNUP_MODE=open`: anyone can sign in and becomes a `member`. Both paths are built and tested.
- Making manga (upload, sample install, every paid starter) needs the role `owner` in this step.
- The sign-in routes answer at `/auth/...` and at `/api/auth/...` (the live proxy strips `/api/`, the local stack has no proxy, and the Google redirect address is registered with `/api`).
- A book with no `owner_id` (live data before the migration) counts as the site owner's and private.
- Avatars are the initial letter. The Google picture address is stored and not rendered.
- Test sign-in has no HTTP route: a command line tool writes a session into a local database.

## Review Focus

1. A forged or replayed sign-in return (reused `state`, missing flow cookie, wrong `nonce`, wrong `aud`, expired token, unverified email): no session is made and the browser lands on `?signin=failed`. Owned by Task 3.
2. `next` used as an open redirect (`//host`, `https://host`, `/\host`, a control character): the browser goes to `/`. Owned by Task 3.
3. The id of a private book, of its editions and of its jobs, tried on every route by a guest and by another signed-in person: 404 on all of them, and a PDF page image is never served with a `public` cache header. Owned by Tasks 9 to 11.
4. Two people upload the same PDF: two books, neither person sees the other's, and deleting one account leaves the other's book and PDF file readable. Owned by Tasks 10 and 13.
5. A dead session (expired, signed out, user deleted) still held as a cookie: the request is a guest's, never a 500; a write answers 401. Owned by Tasks 2 and 13.

---

## Pull request A: accounts on the server (Tasks 1 to 4)

Nothing is enforced on the existing routes yet. After this pull request the server can sign people in and tell the browser who they are.

### Task 1: Settings, people, handles

**Files:**
- Modify: `backend/app/settings.py`, `backend/app/documents.py`
- Create: `backend/app/accounts.py`, `backend/tests/helpers.py`, `backend/tests/test_accounts.py`

**Interfaces:**
- Produces (settings, env name = upper case): `google_client_id: str = ""`, `google_client_secret: str = ""`, `google_redirect_uri: str = "http://localhost:8000/api/auth/google/callback"`, `web_origin: str = "http://localhost:3100"`, `owner_email: str = ""`, `signup_mode: Literal["owner", "open"] = "owner"`, `cookie_secure: bool = True`, `api_docs: bool = False`; property `google_configured -> bool` (id and secret both set).
- Produces (documents, all added to `DOCUMENTS`):
  - `User` (collection `users`): `google_sub: Optional[str]`, `email: str` (lower case), `name: str`, `picture_url: Optional[str]`, `handle: str`, `handle_changed_at: Optional[datetime]`, `role: Literal["owner", "member"]`, `default_visibility: Literal["public", "private"] = "public"`, `welcomed: bool = False`, `free_pages_used: int = 0`, `created_at`. Indexes: `email` unique; `handle` unique; `google_sub` unique and sparse.
  - `Session` (collection `sessions`): `id: str` (SHA-256 hex of the token), `user_id: str`, `created_at`, `last_seen_at`, `expires_at` with a TTL index (`expireAfterSeconds=0`); index on `user_id`.
  - `AuthFlow` (collection `auth_flows`): `id: str` (the `state`), `flow_hash: str`, `code_verifier: str`, `nonce: str`, `next: str`, `created_at` with a TTL index of 600 seconds.
- Produces (`app/accounts.py`):
  - `HANDLE_CHANGE_DAYS = 30`; `RESERVED_HANDLES = frozenset({"owner", "admin", "panelsummary", "me", "you", "settings", "feed", "upload", "books", "api", "auth", "welcome", "dev", "about", "help", "support"})`
  - `normalize_handle(raw: str) -> str` (trim, drop one leading `@`, lower case)
  - `handle_problem(handle: str) -> Optional[str]`: `None` when it has 3 to 20 characters from `a-z`, `0-9`, `_` and is not reserved; else the sentence `"A handle has 3 to 20 characters: letters a to z, numbers and _."` or `"This handle is not available."`
  - `handle_seed(name: str) -> str`: lower-case ASCII letters and digits of the name, words joined by `_`, cut to 16; `"reader"` when fewer than 3 characters are left or the result is reserved.
  - `async free_handle(seed: str) -> str`: the seed, or the seed plus 2 to 4 random digits, not taken.
  - `role_for(email: str) -> Literal["owner", "member"]` (case-insensitive match with `owner_email`; an empty `owner_email` matches nobody)
  - `class HandleError(Exception)` with `.reason: str`
  - `async change_handle(user: User, raw: str, now: datetime) -> None`: same handle is a no-op; first change is free (`handle_changed_at is None`); later changes need 30 days since `handle_changed_at`, else `HandleError("You can change your handle again on <D Month YYYY>.")`; taken → `HandleError("This handle is taken.")`.
  - `user_view(user: User, now: datetime) -> dict`: `id`, `name`, `handle`, `email`, `role`, `default_visibility`, `welcomed`, `handle_can_change_on` (ISO date or `None`).
- Produces (`tests/helpers.py`): `ORIGIN = "http://localhost:3100"`; `api_client(app, *, token: Optional[str] = None, origin: Optional[str] = ORIGIN) -> httpx.AsyncClient` (ASGI transport, base `http://api`, `Origin` header unless `origin` is `None`, cookie `ps_session` when a token is given); `async make_user(role: str = "member", **fields) -> User` (defaults: the two sample people above by role). Task 2 adds `sign_in`.

- [ ] **Step 1: Write failing tests** in `test_accounts.py` (pure tests need no database; the rest use the `needs_mongo` and `_env` pattern of `tests/test_preflight.py:34-44, 209-222` with a random database name `ps_accounts_<hex8>`):
  - `test_handle_rules`: `handle_problem("ab")`, `("a" * 21)`, `("Has Space")`, `("naïve")` give the length sentence; `"admin"` gives "This handle is not available."; `"sample_1"` gives `None`; `normalize_handle(" @Sample ") == "sample"`.
  - `test_handle_seed`: `"Sample Reader" -> "sample_reader"`, `"李" -> "reader"`, `"Admin" -> "reader"`, a 40-letter name is cut to 16.
  - `test_role_for`: with `OWNER_EMAIL=owner@example.test`, `"Owner@Example.Test"` is `owner`, `"reader@example.test"` is `member`; with `OWNER_EMAIL` empty everyone is `member`.
  - `test_free_handle_skips_a_taken_one`, `test_two_users_cannot_share_a_handle_or_an_email` (the second insert raises `DuplicateKeyError`).
  - `test_change_handle`: first change succeeds and sets `handle_changed_at`; a second on the same day raises with the date 30 days on; on day 30 it succeeds; a taken handle raises "This handle is taken."; a reserved one raises with `handle_problem`'s sentence.
- [ ] **Step 2: Run** `cd backend && .venv/bin/python -m pytest tests/test_accounts.py -q` → fails on missing names.
- [ ] **Step 3: Implement** the settings, the three documents and `app/accounts.py`.
- [ ] **Step 4: Run** the file again → passes; run `tests -q` → the whole suite passes as before.
- [ ] **Step 5: Commit** `server: people, handles and the settings for sign-in`.

### Task 2: Sessions, the Origin check, cookies across origins

**Files:**
- Create: `backend/app/sessions.py`, `backend/app/origin.py`, `backend/app/access.py`, `backend/tests/test_sessions.py`, `backend/tests/test_origin.py`
- Modify: `backend/app/main.py`, `backend/tests/helpers.py`, every test file that builds `httpx.AsyncClient(transport=httpx.ASGITransport(app=app), ...)` (use `api_client(app)` instead)

**Interfaces:**
- Produces (`app/sessions.py`): `SESSION_COOKIE = "ps_session"`, `SESSION_DAYS = 30`; `new_token() -> str` (`secrets.token_urlsafe(32)`); `token_id(token: str) -> str`; `async create_session(user_id: str, now: datetime) -> str` (returns the token; only its hash is stored); `async session_user(token: Optional[str], now: datetime) -> Optional[User]` (unknown, expired or user-less → `None`; when `last_seen_at` is more than one day old it sets `last_seen_at = now`, `expires_at = now + 30 days`); `async end_session(token: Optional[str]) -> None`; `async end_all_sessions(user_id: str) -> None`; `set_session_cookie(response, token: str) -> None` (HttpOnly, SameSite=Lax, Path=/, Max-Age 30 days, Secure per `cookie_secure`); `clear_session_cookie(response) -> None`.
- Produces (`app/access.py`, grown in Task 9): `async current_user(request: Request) -> Optional[User]` (reads the cookie once per request, caches on `request.state`); `require_user(user: Optional[User]) -> User` (401, detail `"Sign in first."`); `is_site_owner(user: Optional[User]) -> bool`; `can_make(user: Optional[User]) -> bool` (role `owner`); `require_maker(user: Optional[User]) -> User` (401 as above; 403 `"Making your own manga opens soon."`); `require_site_owner(user) -> User` (401; 404 for anyone else).
- Produces (`app/origin.py`): `class OriginCheckMiddleware`: a request whose method is not GET, HEAD or OPTIONS must carry an `Origin` header found in `settings.cors_origins_list`; otherwise 403 with detail `"This request did not come from the PanelSummary site."` before any route runs.
- Produces (`app/main.py`): `CORSMiddleware(..., allow_credentials=True)`; the Origin check added; `FastAPI(docs_url=None, redoc_url=None, openapi_url=None)` unless `settings.api_docs`.
- Produces (`tests/helpers.py`): `async sign_in(user: User) -> str`.

- [ ] **Step 1: Write failing tests.**
  - `test_sessions.py`: `test_a_session_finds_its_user`; `test_only_the_hash_is_stored` (no stored field equals the token); `test_an_expired_session_is_nobody`; `test_a_session_of_a_deleted_user_is_nobody`; `test_the_session_slides_once_a_day` (seen 2 hours ago: `expires_at` unchanged; seen 25 hours ago: `expires_at == now + 30 days`); `test_sign_out_ends_one_session` and `test_end_all_sessions`; `test_cookie_flags` (the `Set-Cookie` text has `HttpOnly`, `SameSite=lax`, `Path=/`, `Max-Age=2592000`, and `Secure` only when `cookie_secure`).
  - `test_origin.py`: `test_a_write_without_origin_is_refused` (`POST /upload` with `origin=None` → 403 and no book row); `test_a_write_from_another_site_is_refused` (`Origin: https://example.test` → 403); `test_reads_need_no_origin` (`GET /books` → 200); `test_the_preflight_request_passes` (`OPTIONS /upload` with the CORS request headers → 200 with `access-control-allow-credentials: true`); `test_docs_are_off_by_default` (`/docs`, `/redoc`, `/openapi.json` → 404) and `test_docs_can_be_switched_on` (`API_DOCS=true`).
- [ ] **Step 2: Run** both files → fail.
- [ ] **Step 3: Implement.** `main.py` reads settings at import as today; tests that change `CORS_ORIGINS` or `API_DOCS` reload `app.main` the way the suite already reloads settings (follow `_env`).
- [ ] **Step 4: Switch every existing test client to `api_client(app)`** and run `tests -q` → the whole suite passes (the old tests now send `Origin`).
- [ ] **Step 5: Commit** `server: sessions and the check that writes come from our site`.

### Task 3: Sign in with Google

**Files:**
- Create: `backend/app/google.py`, `backend/app/api/auth.py`, `backend/tests/test_google.py`, `backend/tests/test_auth_api.py`
- Modify: `backend/app/main.py`, `backend/app/accounts.py`

**Interfaces:**
- Consumes: Task 1 settings and documents, Task 2 sessions.
- Produces (`app/google.py`): `AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"`, `TOKEN_URL = "https://oauth2.googleapis.com/token"`, `ISSUERS = ("https://accounts.google.com", "accounts.google.com")`, `SCOPES = "openid email profile"`; `pkce_pair() -> tuple[str, str]` (verifier of 64 URL-safe characters, challenge = base64url SHA-256 without padding); `auth_url(state: str, challenge: str, nonce: str) -> str` (`response_type=code`, `code_challenge_method=S256`, `redirect_uri` = the setting, never the request); `@dataclass GoogleClaims(sub, email, email_verified, name, picture)`; `class GoogleError(Exception)`; `read_id_token(id_token: str, *, nonce: str, now: datetime) -> GoogleClaims` (decodes the payload; requires `iss` in `ISSUERS`, `aud == google_client_id`, `exp > now`, the same `nonce`, `email_verified is True`, non-empty `sub` and `email`; the token comes straight from Google's token endpoint over TLS, so its signature is not checked, and a comment says so); `async exchange_code(code: str, verifier: str) -> str` (POST to `TOKEN_URL`, 10 second timeout, returns `id_token`, raises `GoogleError` on any other answer); `safe_next(raw: Optional[str]) -> str` (returns `raw` only when it starts with one `/`, has no `//` at the start, no backslash, no character below space, and is at most 512 long; else `"/"`).
- Produces (`app/accounts.py`): `async person_from_google(claims: GoogleClaims, now: datetime) -> Optional[User]`: found by `google_sub` → email and role refreshed; else a row with that email and no `google_sub` (the owner row made by the migration) → it takes the `google_sub`; else created when `signup_mode == "open"` or `role_for(email) == "owner"` (name from Google cut to 40, handle from `free_handle(handle_seed(name))`, one retry on a handle clash); else `None`.
- Produces (`app/api/auth.py`, `router = APIRouter()`, mounted twice in `main.py`: `prefix="/auth"` and `prefix="/api/auth"`):
  - `GET /google/start?next=` → 503 `"Sign-in with Google is not set up on this server."` when not `google_configured`; else stores an `AuthFlow`, sets the cookie `ps_flow` (random value; HttpOnly, SameSite=Lax, Path=/, Max-Age 600, Secure per setting) and answers 302 to `auth_url(...)`.
  - `GET /google/callback?state=&code=` → always answers 302 to `web_origin + next` and clears `ps_flow`. The flow row is deleted when read (one use). Success sets the session cookie. Signup closed for this person → `signin=closed` is added to the query of `next` and no user row is made. Anything wrong (no row, cookie hash mismatch, `error=` from Google, `GoogleError`) → `signin=failed`.

- [ ] **Step 1: Write failing tests.**
  - `test_google.py` (no database): `test_pkce_challenge_is_the_s256_of_the_verifier`; `test_auth_url_has_exactly_these_parts` (parsed query: `client_id`, `redirect_uri` equal to the setting, `response_type=code`, `scope=openid email profile`, `state`, `nonce`, `code_challenge`, `code_challenge_method=S256`); `test_read_id_token_accepts_a_good_token`; one refusal test each for wrong `iss`, wrong `aud`, past `exp`, other `nonce`, `email_verified` false or missing, missing `sub`, text that is not three base64 parts; `test_safe_next` with the table `"/books/abc?x=1" -> same`, `None -> "/"`, `"" -> "/"`, `"//example.test" -> "/"`, `"https://example.test" -> "/"`, `"/\\example.test" -> "/"`, `"/a\nb" -> "/"`, `"books" -> "/"`, a 600-character path → `"/"`.
  - `test_auth_api.py` (database; `google.exchange_code` is monkeypatched to return a token built by a local `fake_id_token(**claims)` helper; settings `GOOGLE_CLIENT_ID=test-client`, `GOOGLE_CLIENT_SECRET=test-secret`, `OWNER_EMAIL=owner@example.test`, `COOKIE_SECURE=false`): `test_start_without_google_settings_is_503`; `test_start_redirects_to_google_and_keeps_the_flow`; `test_the_owner_signs_in` (callback → 302 to `http://localhost:3100/`, a `ps_session` cookie, one user with role `owner`, a handle and `welcomed is False`; the flow row is gone); `test_next_brings_the_person_back` (`next=/books/abc` → `Location` ends `/books/abc`); `test_a_stranger_is_turned_away_in_owner_mode` (302 to `/?signin=closed`, no user row, no session cookie); `test_a_stranger_becomes_a_member_in_open_mode`; `test_the_same_google_person_signs_in_twice_as_one_user`; `test_the_owner_row_made_before_sign_in_is_claimed` (a user row with the owner email and no `google_sub` gets the `sub`; still one user); `test_state_cannot_be_used_twice`; `test_callback_without_the_flow_cookie_fails`; `test_callback_with_another_browsers_flow_cookie_fails`; `test_google_saying_no_fails` (`error=access_denied`); `test_an_unverified_email_fails`; `test_both_mount_points_answer` (`/auth/google/start` and `/api/auth/google/start` both 302); `test_nothing_private_is_logged` (with `caplog` at DEBUG over a full sign-in: no record contains the email, the code, the state, the verifier or the session token).
- [ ] **Step 2: Run** both files → fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both files, then `tests -q` → pass. `tests/test_static_guards.py` still passes (no banned word in the new files).
- [ ] **Step 5: Commit** `server: sign in with Google`.

### Task 4: Who am I, profile, sign out, the dev session tool

**Files:**
- Modify: `backend/app/api/auth.py`, `backend/tests/test_auth_api.py`
- Create: `backend/app/dev_session.py`, `backend/tests/test_dev_session.py`

**Interfaces:**
- Produces (same router, so each exists under both prefixes):
  - `GET /me` → `{"user": user_view | null, "signup": "owner" | "open", "google": bool, "can_make": bool}`; when a user is signed in it re-sends the session cookie (fresh Max-Age) and sets `Cache-Control: no-store`.
  - `POST /me` body `ProfileBody(name: Optional[str], handle: Optional[str], default_visibility: Optional[Literal["public", "private"]], welcomed: Optional[bool])` (`extra="forbid"`) → the new `user_view`. 401 for a guest. Name: trimmed, 1 to 40 characters, no character below space, else 422 `"A name has 1 to 40 characters."`. Handle errors are 422 with the `HandleError` sentence. Saving a handle also sets `welcomed`.
  - `POST /signout` → `{"ok": true}`, ends this session, clears the cookie; a guest gets the same answer.
- Produces (`app/dev_session.py`): `class DevSessionRefused(Exception)`; `check_allowed(mongodb_url: str, environ: Mapping[str, str]) -> None` (raises unless `environ["DEV_SESSIONS"] == "1"` and the URL's host is `127.0.0.1` or `localhost` and the URL carries no user name or password); `async make_dev_session(role: Literal["owner", "member"]) -> str` (upserts the sample person of that role with `welcomed=True`, returns a new session token); `main(argv)`: `python -m app.dev_session owner|member --out <file>` writes `{"role": ..., "token": ..., "handle": ...}` to the file with mode 600 and prints one line without the token; exit code 2 with one plain line when refused.

- [ ] **Step 1: Write failing tests.**
  - `test_auth_api.py`: `test_me_for_a_guest` (`{"user": None, "signup": "owner", "google": False, "can_make": False}`); `test_me_for_the_owner` (`can_make` true, `user.email` present, `Cache-Control: no-store`, a fresh `Set-Cookie`); `test_me_for_a_member` (`can_make` false); `test_me_with_a_dead_cookie_is_a_guest` (never 500); `test_profile_changes` (name, default visibility, welcomed); `test_profile_refuses_a_bad_name`; `test_profile_handle_rules_reach_the_person` (the 30-day sentence comes back as the 422 detail); `test_profile_needs_a_session` (401); `test_profile_refuses_unknown_fields` (`{"role": "owner"}` → 422 and the role is unchanged); `test_sign_out_makes_the_cookie_useless` (the old token then reads as a guest).
  - `test_dev_session.py`: `test_refused_without_the_switch`; `test_refused_for_a_database_with_a_password` (`mongodb://u:p@127.0.0.1:27017`); `test_refused_for_a_database_on_another_machine` (`mongodb://db.example.test:27017`); `test_makes_a_working_session_locally` (the token reads back as the sample owner through `GET /auth/me`); `test_the_file_is_private_and_the_line_has_no_token` (mode 600; captured output does not contain the token).
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** the two files and `tests -q` → pass.
- [ ] **Step 5: Commit** `server: who am I, profile, sign out, and a local test session`.
- [ ] **Step 6: Pull request A** "Step 2a: accounts on the server" into `release/v0.4`. CI green, whole-PR review, merge.

---

## Pull request B: sign-in in the interface (Tasks 5 to 8)

### Task 5: The browser knows who is signed in

**Files:**
- Modify: `frontend/lib/api.ts`, `frontend/lib/features.ts`, `frontend/app/layout.tsx`, `start.sh`, `frontend/scripts/seed_fixture_db.py`, `frontend/scripts/seed-fixture.ts` (header text and the call only), `.gitignore` if `.dev/` is not already ignored, tests that pin `accounts: false`
- Create: `frontend/lib/me.tsx`, `frontend/lib/me.test.tsx`, `scripts/look/session.mjs`

**Interfaces:**
- Produces (`lib/api.ts`): every `fetch` sends `credentials: "include"`; `uploadPdf` sets `xhr.withCredentials = true`; types `MeUser { id; name; handle; email; role: "owner" | "member"; default_visibility: "public" | "private"; welcomed: boolean; handle_can_change_on: string | null }` and `Me { user: MeUser | null; signup: "owner" | "open"; google: boolean; can_make: boolean }`; `getMe(): Promise<Me>`, `updateMe(patch): Promise<MeUser>`, `signOut(): Promise<void>`, `signInUrl(next: string): string` (`${API_URL}/auth/google/start?next=${encodeURIComponent(next)}`).
- Produces (`lib/me.tsx`, client): `type MeState = { status: "loading" | "ready" | "offline"; user: MeUser | null; signup: "owner" | "open"; google: boolean; canMake: boolean; refresh: () => Promise<void> }`; `MeContext`; `MeProvider({ children, value? })` (loads `getMe()` once on mount; `value` is for tests); `useMe(): MeState`. A failed load is `offline` with `user: null`. The root layout wraps the page in `MeProvider`, so the reader group has it too.
- Produces (`start.sh`): the web is started with `NEXT_PUBLIC_API_URL="http://localhost:$API_PORT"` and the script prints `Open http://localhost:$WEB_PORT`; the API (not the runner, not the worker) also gets `WEB_ORIGIN="http://localhost:$WEB_PORT"`, `GOOGLE_REDIRECT_URI="http://localhost:$API_PORT/api/auth/google/callback"`, `COOKIE_SECURE=false`, and `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OWNER_EMAIL` taken from the environment or else from the macOS Keychain items `panelsummary_google_client_id`, `panelsummary_google_client_secret`, `panelsummary_owner_email`, never echoed; when they are missing the stack still starts.
- Produces (fixture seed): two people in the fixture database, `Sample Owner` (role `owner`) and `Sample Reader` (role `member`), both `welcomed`; a session for each; the tokens written to `.dev/fixture-sessions.json` (`{"owner": "<token>", "member": "<token>"}`, mode 600, git-ignored). The seed keeps its refusal of any database but the fixture one.
- Produces (`scripts/look/session.mjs`): `export async function signInAs(context, who /* "owner" | "member" | "guest" */)`: reads `.dev/fixture-sessions.json` and adds the cookie `ps_session` for the host `localhost`; `"guest"` clears cookies; throws one plain line when the file is missing.

- [ ] **Step 1: Write failing tests** (`me.test.tsx`, vitest with a mocked `getMe`): a guest answer gives `status: "ready"`, `user: null`; an owner answer gives `canMake: true`; a rejected load gives `status: "offline"`; `refresh()` loads again. Add to the existing api tests (or a new `frontend/lib/api.test.ts`): `fetch` is called with `credentials: "include"`; `signInUrl("/books/a?x=1")` ends with `next=%2Fbooks%2Fa%3Fx%3D1`.
- [ ] **Step 2: Run** `cd frontend && npx vitest run lib` → fail. **Step 3: Implement**; set `FEATURES.accounts` to `true` and repair the tests that pinned the hidden state so that they pin the new one (`AppShell.test.tsx`, `SettingsScreen.test.tsx`, `chapters.test.ts`): Settings still draws only the panels in `BUILT` until Task 7.
- [ ] **Step 4: Run** `npx tsc --noEmit && npx vitest run` → pass. Start the fixture stack, seed `--state done`, and confirm by hand with `curl` that `GET http://localhost:8000/auth/me` with the owner token as the cookie answers the sample owner. `./stop.sh`.
- [ ] **Step 5: Commit** `web: the browser sends its session and knows who is signed in`.

### Task 6: The rail foot, the sign-in dialog and sheet

**Files:**
- Create: `frontend/components/account/SignInDialog.tsx`, `SignInDialog.module.css`, `GoogleButton.tsx`, `GoogleButton.module.css`, `SignInProvider.tsx`, `SignInNotice.tsx`, `signin.ts`, `signin.test.ts`, `account.test.tsx`; `frontend/public/fonts/ui/roboto-500-latin.woff2` and its licence file beside it
- Modify: `frontend/components/shell/SideRail.tsx`, `AppShell.tsx`, `shell.module.css`, `frontend/app/layout.tsx`, `frontend/lib/words.ts`, `frontend/scripts/fetch-fonts.mjs`, the font-face file that declares the UI fonts

**Interfaces:**
- Consumes: `useMe()`, `signInUrl()`.
- Produces (`signin.ts`, pure): `currentNext(pathname: string, search: string): string` (path plus query without the `signin` parameter); `signinResult(search: string): "closed" | "failed" | null`; `withoutSigninParam(href: string): string`.
- Produces: `SignInProvider` with `useSignIn(): { open: () => void }` and the single dialog instance; `SignInDialog` is a `role="dialog"` with `aria-label="Sign in"`, a Close button with `aria-label="Close"`, focus kept inside, Esc closes, focus returns to the control that opened it; from 821 px it is a centred dialog 480 px wide, at 820 px and below a bottom sheet (frames `B4SignIn`, `B4SignInPhone` in the design folder `design-B`; values in its `design-notes/components.md`).
- Words (`lib/words.ts`, exact): burst `HI!`; title `Sign in to keep your shelf`; body `Sign in to keep your own shelf of manga.`; button `Continue with Google`; small print `We use your Google name, photo and email. We never post to your Google account.`; rail foot for a guest in open mode `Read as a guest. Sign in to keep your own shelf.` with the button `Sign in`; notice for `closed`: `Sign-in for everyone opens soon.`; notice for `failed`: `Sign-in did not work. Try again.` The frame's line "You get 10 free manga pages." is NOT shown in this step.
- The Google button follows Google's rules: the official "G" mark (the SVG in `design-notes/components.md`, section Google button, used unchanged), label in Roboto Medium, light: white fill, 1 px `#747775`, text `#1F1F1F`; dark: fill `#131314`, 1 px `#8E918F`, text `#E3E3E3`; at least 44 px high. It is a link to `signInUrl(currentNext(...))`, not a script.
- Rail foot: signed in → the initial letter, the name and `@handle` (frame `B2Settings`); guest in open mode → the sentence and the `Sign in` button (frame `B2FeedDesktop`); guest in owner mode, or while `status` is `loading`, → nothing. `AppShell` drops its `account` prop; `SideRail` reads `useMe()`.
- `SignInNotice` (in the app frame and the reader frame): shows the notice for `?signin=closed|failed` once and removes the parameter from the address with `history.replaceState`.

- [ ] **Step 1: Write failing tests.** `signin.test.ts`: the three pure functions, including `currentNext("/books/a", "?signin=failed&x=1") === "/books/a?x=1"`. `account.test.tsx` (static render with `MeContext` values): the rail foot in the four cases above (owner-mode guest renders no sign-in text at all); the dialog has the label, the title, the Google link with an `href` that starts with the API address and carries `next`; no text "10 free" anywhere; the notice texts.
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** `npx tsc --noEmit && npx vitest run` → pass.
- [ ] **Step 5: Commit** `web: the rail foot and the sign-in dialog`.

### Task 7: First sign-in, Settings Account and Privacy, sign out

**Files:**
- Create: `frontend/components/account/HandleDialog.tsx`, `HandleDialog.module.css`, `frontend/components/settings/AccountPanel.tsx`, `PrivacyPanel.tsx`, `frontend/components/account/handle.ts`, `handle.test.ts`
- Modify: `frontend/components/settings/SettingsScreen.tsx`, `chapters.ts`, `settings.module.css`, their tests, `frontend/lib/words.ts`, `frontend/components/account/SignInProvider.tsx` (mounts the handle dialog)

**Interfaces:**
- Produces (`handle.ts`, pure, the same rules as the server): `cleanHandle(raw: string): string`; `handleProblem(handle: string): string | null` (the same two sentences as Task 1).
- `HandleDialog`: shown once, when `user && !user.welcomed`. Title `This is your handle`; body `People see it next to the manga you make. You can change it now. After that, once every 30 days.`; a field with the `@` prefix holding the suggested handle; buttons `Keep it` (sends `{welcomed: true}`) and `Save` (the orange one; sends `{handle}`); a server refusal shows its sentence under the field with `role="alert"`. Same dialog rules as Task 6.
- Settings: `BUILT` gains `"privacy"` and `"account"`. `settingsChapters(features, me)`: Privacy only when signed in; Account always when `features.accounts`.
  - Privacy panel: switch `New manga are public` (on = `default_visibility: "public"`), hint `Each manga also has its own Keep private switch.`
  - Account panel, signed in: field `Display name` (saves on blur and on Enter; result line `Saved.`), field `Handle` with the `@` prefix and a `Save handle` button (disabled with the line `You can change your handle again on <date>.` when `handle_can_change_on` is in the future), `Email` (plain text), `Sign-in method` `Google`, button `Sign out` (after it the page is loaded again with `window.location.reload()`, so nothing of the signed-in person stays in memory). "Change photo" is not built. "Delete account…" comes in Task 15.
  - Account panel, guest: when `google` is true the Google button; in owner mode the line `For now only the owner of this site can sign in.`; in open mode the Task 6 body line. When `google` is false: `Sign-in is not set up on this server.`

- [ ] **Step 1: Write failing tests**: `handle.test.ts` (same table as the server test); `SettingsScreen.test.tsx` and `chapters.test.ts` (guest: Account only, with the owner-mode line; signed in: Privacy and Account, numbered in order; the email shows; the handle button is disabled with the date line when the date is in the future); a static render of `HandleDialog` (title, both buttons, the field value).
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** `npx tsc --noEmit && npx vitest run` → pass.
- [ ] **Step 5: Commit** `web: your handle, and Settings for your account and privacy`.

### Task 8: Look check for the account screens

**Files:**
- Create: `scripts/look/account-check.mjs`
- Modify: `scripts/look/README.md`, `scripts/look/shots.mjs` and the other look scripts only so that they call `signInAs(context, "owner")` before the first page (their checks stay as they are)

**Interfaces:**
- Consumes: `signInAs` (Task 5); the fixture stack.
- `account-check.mjs` installs the abort of every non-GET request on the context before any page (as the other scripts do), then for 1440×900 light and dark and 390×844 light and dark, and for `guest` (the stack as started: owner mode), `owner` and `member`: the rail foot or tab bar; the sign-in dialog or sheet (opened from Settings → Account for the guest); Settings → Account and Privacy; the handle dialog (by answering `GET /auth/me` in the browser with `welcomed: false`); the two notices (`?signin=closed`, `?signin=failed`). It answers `GET /auth/me` in the browser to show open mode. Checks per screen: no horizontal overflow, targets at least 44 px, sentences at least 16 px, labels at least 14 px, focus stays inside an open dialog and returns on close, the Google link's `href` host is the API host, zero non-GET requests left the browser. Screenshots go to the folder given by `--out`.

- [ ] **Step 1:** Write the script. **Step 2:** Run it on the fixture stack; fix what it finds in the Task 6 and 7 files; run every other look script (`shots.mjs --fixture`, `book-check.mjs`, `pickup-check.mjs`, `edge-check.mjs`, `upload-check.mjs`, `reader-check.mjs`, `settings-check.mjs`, `errors-check.mjs`) → 0 FAIL and zero unexpected non-GET. `./stop.sh`; ports 3100, 8000, 8788, 27018 free.
- [ ] **Step 3: Commit** `dev: a look check for the account screens`.
- [ ] **Step 4: Pull request B** "Step 2b: sign-in in the interface" into `release/v0.4`. CI green, whole-PR review, screenshots to the owner, merge.
- [ ] **Step 5 (the owner, on their own computer; never automated, nobody else types a Google password):** `./start.sh`, open `http://localhost:3100`, Settings → Account → Continue with Google, in Chrome and in Safari. Expected: back on Settings, signed in, the handle dialog once. The result is recorded in the build ledger.

---

## Pull request C: ownership on the server (Tasks 9 to 13)

Order of work: Tasks 9, 10, 12, 11, 13. The sample rules (Task 12) come before the table of every route (Task 11), because that table and the coverage test include the sample routes.

### Task 9: Books have an owner, and one module decides who may do what

**Files:**
- Modify: `backend/app/documents.py`, `backend/app/access.py`, `backend/app/api/library.py` (`book_view` only), `scripts/fixtures/seed_states.py` and `frontend/scripts/seed_fixture_db.py` (stop creating the old index; give fixture books to the sample owner, one of them private)
- Create: `backend/tests/test_access.py`

**Interfaces:**
- Produces (`documents.py`): `LibraryBook.owner_id: Optional[str] = None`, `LibraryBook.visibility: Literal["public", "private"] = "public"`; its index becomes `IndexModel([("owner_id", 1), ("pdf_hash", 1)], unique=True)` (the single-field `pdf_hash` index is no longer declared). `Edition.lane: Optional[str] = None`, `Edition.started_by: Optional[str] = None`; the same two fields on `GenerationJob`.
- Produces (`access.py`, pure rules first):
  - `is_private(book) -> bool`: `book.owner_id is None or book.visibility == "private"`.
  - `owns(book, user) -> bool`: `user` is set and (`book.owner_id == str(user.id)`, or `book.owner_id is None and is_site_owner(user)`).
  - `can_read(book, user) -> bool`: not private, or `owns`, or `is_site_owner(user)`.
  - `can_edit(book, user) -> bool`: `owns` or `is_site_owner(user)`.
  - `can_start_run(book, user) -> bool`: `can_edit and can_make(user)`.
  - `can_see_source(book, user, *, is_sample: bool) -> bool`: `can_edit`, or `is_sample and can_read`.
  - `async book_for_read(book_id: str, user) -> LibraryBook` (bad id, missing or not readable → 404 `"Book not found"`); `async book_for_write(book_id, user) -> LibraryBook` (not readable → 404; guest → 401 `"Sign in first."`; readable but not editable → 403 `"This manga belongs to someone else."`); `async edition_for_read(edition_id, user) -> tuple[Edition, LibraryBook]`; `async edition_for_write(edition_id, user) -> tuple[Edition, LibraryBook]`; `async job_for_read(job_id, user) -> GenerationJob` (a job whose book the person cannot read → 404); `async require_source(book, user) -> None` (404); `async books_for(user, scope: Literal["mine", "public"]) -> list[LibraryBook]` (`mine` for a guest is the public list; for the site owner it includes books with no `owner_id`; `public` excludes books with no `owner_id`), newest first.
- Produces (`library.py`): `book_view(book, viewer: Optional[User], owner: Optional[User]) -> dict` adds `owner_handle` (the owner's handle or `None`), `visibility` (`"private"` when `is_private`), `mine`, `can_edit`, `can_make` (`can_start_run`), `can_see_source`; `is_sample` becomes: the sample hash AND (`owner_id is None` or the owner's role is `owner`). `async owners_of(books) -> dict[str, User]` loads the owners in one query.

- [ ] **Step 1: Write failing tests** (`test_access.py`). A pure table test `test_rules` over viewer ∈ {guest, other member, the book's owner (a member), the site owner} × book ∈ {public, private, no owner}: `can_read` is true for everyone on public; on private only for its owner and the site owner; on no-owner only for the site owner. `can_edit`: its owner and the site owner. `can_start_run`: only the site owner (a member who owns a book cannot start a run in this step). `can_see_source`: `can_edit`, plus everyone who can read when `is_sample`. Database tests: `test_book_for_read_hides_a_private_book_as_404`; `test_book_for_write_answers_401_403_404` (guest on public → 401, other member on public → 403, other member on private → 404); `test_edition_and_job_follow_their_book`; `test_books_for` (the four viewers × two scopes); `test_two_people_can_hold_the_same_pdf` (two `LibraryBook` rows with one hash and two owners insert; a second row for the same owner raises `DuplicateKeyError`); `test_book_view_for_each_viewer` (the six new keys).
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** `tests -q` → pass (routes are not changed yet; `book_view` callers pass `viewer=None` for now).
- [ ] **Step 5: Commit** `server: books have an owner, and one module decides who may do what`.

### Task 10: Books, uploads and the PDF behind the access module

**Files:**
- Modify: `backend/app/api/library.py`, `backend/tests/helpers.py`, the tests that upload (`test_generate_journey.py`, `test_provider_stop.py`, `test_edition_timings.py`, `test_samples.py`, `test_continue.py` and any other that posts)
- Create: `backend/tests/test_ownership.py`

**Interfaces:**
- Consumes: Task 9.
- Produces (`tests/helpers.py`): `async owner_client(app) -> httpx.AsyncClient` (makes the sample owner and a session; the existing journey tests use it).
- Routes (every handler takes `user = Depends(current_user)` and calls the access module inside its body):
  - `POST /upload`: `require_maker`. The duplicate check is `owner_id == me and pdf_hash == h`. The new book gets `owner_id`, `visibility = user.default_visibility`; the parse job gets `started_by`. A second person's upload of the same PDF makes a second book and never returns the first person's.
  - `GET /books?scope=mine|public` (default `mine`) → `books_for`.
  - `GET /books/{id}`, `GET /books/{id}/preflight` → `book_for_read`.
  - `GET /books/{id}/pdf/info`, `GET /books/{id}/pdf/page/{n}` → `book_for_read` then `require_source`. The image answers `Cache-Control: private, max-age=604800` and `Vary: Cookie`.
  - New `POST /books/{id}/visibility` body `{"visibility": "public" | "private"}` → `book_for_write`; returns `book_view`.
- `get_book_or_404` is removed from `library.py`; `editions.py` still imports it until Task 11, so keep a thin private alias there if needed and remove it in Task 11.

- [ ] **Step 1: Write failing tests** (`test_ownership.py`): `test_a_guest_cannot_upload` (401, no file written to `storage/pdfs`); `test_a_member_cannot_upload_yet` (403 with "Making your own manga opens soon."); `test_the_owner_uploads_and_owns_the_book`; `test_a_new_book_takes_the_persons_default_visibility`; `test_the_same_pdf_twice_by_one_person_is_one_book` (`cached: True`); `test_the_same_pdf_by_two_people_is_two_books` (insert the second person's book through the route with a second maker made by `make_user(role="owner", email="second@example.test", handle="second")`: neither `GET /books` lists the other's); `test_a_guest_sees_only_public_books`; `test_a_member_sees_their_own_shelf_not_the_owners`; `test_scope_public`; `test_a_private_book_is_404_for_others` on `GET /books/{id}`, `/preflight`, `/pdf/info`, `/pdf/page/1`; `test_pdf_pages_are_for_the_maker_only` (a guest on a PUBLIC book → 404 on both PDF routes); `test_the_pdf_image_is_never_publicly_cached` (the header text); `test_keep_private_switch` (owner: public → private → a guest now gets 404; another member → 403 on a public book, 404 on a private one; a guest → 401).
- [ ] **Step 2: Run** → fail. **Step 3: Implement**; move the existing tests to `owner_client`. **Step 4: Run** `tests -q` → pass.
- [ ] **Step 5: Commit** `server: books, uploads and PDF pages check who is asking`.

### Task 11: Editions, pages, jobs, receipts and every paid start

**Files:**
- Modify: `backend/app/api/editions.py`, `backend/app/api/library.py` (drop the alias), `backend/tests/test_ownership.py`
- Create: `backend/tests/test_access_matrix.py`, `backend/tests/test_access_coverage.py`

**Interfaces:**
- Consumes: Tasks 9 and 10.
- Routes:
  - Paid starters: `POST /books/{id}/editions` (also the continue path), `POST /editions/{id}/resume`, `POST /editions/{id}/approve-plan`, `POST /editions/{id}/pages/{n}/redraw` → `book_for_write` or `edition_for_write` first (so a private book stays a 404), then `require_maker`. A new `Edition` gets `lane="owner"`, `started_by=str(user.id)`; `_queue_job(edition, message, user)` puts both on the job. `redraw_page` no longer calls the `resume` route function: both call one inner `async _resume(edition, user)`.
  - `POST /editions/{id}/cancel` → `edition_for_write` (the book's owner may always stop a run).
  - `GET /books/{id}/parts`, `GET /books/{id}/editions` → `book_for_read`; `GET /editions/{id}`, `GET /editions/{id}/pages/{n}` → `edition_for_read`; `GET /jobs/{id}` → `job_for_read`.
  - `GET /editions/{id}/receipts` → `edition_for_read`, then 404 unless `can_edit` (the worker is not called for anyone else).
- Reduced views: `edition_view(edition, *, full: bool)` and `job_view(job_id, *, full: bool)`; `full` is `can_edit(book, user)`. When not full: `policy` is `{}`, `totals` is a zero `Totals()`, `provider_stop`, `error` and `timings` are `None`, `stage_failures` is `[]`, the job's `events` is `[]` and its `error` is `None`; every view carries `"reduced": true | false`. The shapes do not change.

- [ ] **Step 1: Write failing tests.**
  - `test_access_matrix.py`: one parametrized test over viewer ∈ {guest, other member, site owner} × book ∈ {public, private} (both owned by the site owner, each with one finished edition of two pages and its jobs, made by direct inserts) × every route of the app with real ids. Expected status: reads of a public book 200 for all, except `pdf/info`, `pdf/page/1`, `receipts` → 404 for guest and member; every read of the private book → 404 for guest and member, 200 for the owner; writes: guest → 401 on public and 404 on private, member → 403 on public (paid starters, cancel and visibility) and 404 on private; `POST /upload` and `POST /samples/{id}` have no book: guest 401, member 403 and 404 as Tasks 10 and 12 say; owner → not 401/403/404. The table is written out in the test file, one row per route, so that a new route without a row fails `test_every_route_has_a_row`.
  - `test_access_coverage.py`: `test_every_handler_calls_the_access_module` (for each `APIRoute` in `app.routes`, `inspect.getsource(route.endpoint)` contains one of `book_for_read(`, `book_for_write(`, `edition_for_read(`, `edition_for_write(`, `job_for_read(`, `books_for(`, `require_maker(`, `require_user(`, `require_site_owner(`, unless its path is in the written allow-list: `/health`, `/status`, `/samples`, `/samples/{sample_id}/preview`, `/samples/{sample_id}/pdf/page/{page_number}`, and the paths under `/auth` and `/api/auth`); `test_no_route_file_loads_a_book_or_edition_by_id_itself` (no `LibraryBook.get(`, `Edition.get(`, `GenerationJob.get(` in `app/api/*.py`).
  - `test_ownership.py`: `test_a_member_cannot_start_any_run` (the four starters → 403, and no job row is added); `test_runs_record_lane_and_starter` (edition and job after generate, resume, approve and redraw); `test_redraw_goes_through_the_same_check_as_resume`; `test_a_reader_gets_the_reduced_views` (a guest on a public book: `reduced` true, `policy == {}`, `cost_usd == 0`, no events; the owner: `reduced` false, the real values); `test_receipts_do_not_call_the_worker_for_a_stranger` (the fake worker counts zero calls).
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** `tests -q` → pass.
- [ ] **Step 5: Commit** `server: editions, pages, jobs and every paid start check who is asking`.

### Task 12: The sample

**Files:**
- Modify: `backend/app/samples.py`, `backend/app/api/samples.py`, `backend/tests/test_samples.py`

**Interfaces:**
- `POST /samples/{id}` → `require_site_owner`. The installed book belongs to that user and is `public`. It adopts an existing book only when that book has the sample hash and is the site owner's (same `owner_id`, or none). A member's own book with the same PDF is left alone and is never `is_sample`.
- `GET /samples` → for each sample `installed: bool` and, when a public installed copy exists, its `book_id` and `edition_id`; open to everyone.
- The preview and the sample's own PDF page route stay open to everyone.

- [ ] **Step 1: Write failing tests**: `test_only_the_site_owner_installs` (guest 401, member 404); `test_the_installed_sample_is_the_owners_and_public`; `test_install_adopts_the_owners_own_upload_of_the_same_pdf` (replaces `test_install_adopts_a_book_uploaded_from_the_same_pdf`); `test_a_members_copy_is_left_alone_and_is_not_the_sample`; `test_a_guest_can_find_and_read_the_installed_sample` (`GET /samples` gives the ids; the book, its pages and its PDF pages answer 200 for a guest, because it is the sample); `test_a_guest_gets_no_ids_when_the_sample_is_private`.
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** `tests -q` → pass.
- [ ] **Step 5: Commit** `server: the sample belongs to the site owner and is open to read`.

### Task 13: Delete account, and the migration of the books that exist

**Files:**
- Create: `backend/app/deletion.py`, `backend/app/migrate.py`, `backend/tests/test_delete_account.py`, `backend/tests/test_migrate.py`
- Modify: `backend/app/api/auth.py`, `backend/app/jobs/runner.py` and `backend/app/jobs/generate.py` only where a missing book or edition must end a job quietly

**Interfaces:**
- Produces (`deletion.py`): `async delete_book(book: LibraryBook) -> None` (asks its active jobs to stop, then removes its jobs, pages, artifacts, understandings, editions and source, the folder `storage/cache/{book_id}`, the book row, and the PDF file only when no other book row has that hash); `async delete_account(user: User) -> dict` (every book of the user through `delete_book`, then all sessions, then the user row; returns counts).
- Produces (`api/auth.py`): `POST /delete` body `{"handle": str}` → 401 for a guest; 409 `"The owner account can't be deleted here."` for the role `owner`; 422 `"Type your handle to confirm."` when the handle is not the person's; else `delete_account`, the cookie cleared, `{"ok": true}`.
- Runner: a job whose book or edition no longer exists ends with status `cancelled` and the message `The book was deleted.`; it does not raise and writes no page, artifact or understanding row.
- Produces (`migrate.py`): `async step2(*, apply: bool) -> dict` with the counts `owner_user` (`"created"` | `"exists"`), `books_given_owner`, `books_made_private`, `books_left_public`, `old_index_dropped` (bool); `main(argv)`: `python -m app.migrate step2 [--apply]`, prints the counts as lines, exit code 2 with one line when `OWNER_EMAIL` is empty or another run holds the lock (a row `{_id: "step2"}` in the collection `migration_locks`, removed at the end, also on error). What it does when applied: make the owner's user row from `OWNER_EMAIL` when missing (no `google_sub`; the handle is `free_handle("reader")`, never made from the email, and the person changes it at first sign-in; `welcomed=False`); give every book with no `owner_id` to that user; set those books `private`, except the book whose hash is a sample hash, which is set `public`; drop the index named `pdf_hash_1` on `library_books` when it exists. A dry run writes nothing and takes no lock. A second applied run changes nothing.

- [ ] **Step 1: Write failing tests.**
  - `test_delete_account.py`: `test_a_member_deletes_their_account` (user row, sessions and their books with every dependent row are gone; the old cookie reads as a guest); `test_the_wrong_handle_deletes_nothing`; `test_the_owner_account_cannot_be_deleted_here` (409, everything still there); `test_another_persons_copy_of_the_pdf_survives` (two books on one hash: after deleting one account the file is still on disk and the other book's `pdf/info` answers 200; after deleting the last holder the file is gone); `test_a_job_of_a_deleted_book_ends_quietly` (`await execute(await claim_job())` on a queued generate job whose edition was deleted: the job is `cancelled`, no exception, no `EditionPage` row is made).
  - `test_migrate.py` (old-style data made with raw inserts and the old unique index created by hand): `test_dry_run_writes_nothing`; `test_apply_gives_every_book_to_the_owner_and_hides_all_but_the_sample`; `test_apply_drops_the_old_index_so_two_people_can_hold_one_pdf`; `test_apply_twice_is_the_same_as_once`; `test_the_owner_row_is_claimed_at_first_sign_in` (after the migration, the Task 3 callback with the owner's email keeps the same user id, so the books are theirs); `test_refuses_without_an_owner_email` (exit code 2); `test_refuses_while_another_run_holds_the_lock`.
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** `tests -q` → pass.
- [ ] **Step 5: Commit** `server: delete account, and the migration that gives the old books to the owner`.
- [ ] **Step 6: Pull request C** "Step 2c: ownership on the server" into `release/v0.4`. CI green, whole-PR review on the most capable model (this is the security boundary), merge.

---

## Pull request D: ownership in the interface (Tasks 14 to 16)

### Task 14: Only the maker sees the making controls; Keep private

**Files:**
- Modify: `frontend/lib/api.ts`, `frontend/components/shell/SideRail.tsx`, `TabBar.tsx`, `nav.ts`, `frontend/components/shelf/ShelfScreen.tsx`, `Stand.tsx`, `PickedVolume.tsx`, `pickup.ts`, `useSample.ts`, `FirstRun.tsx`, `frontend/components/shelf/AddBookScreen.tsx`, `frontend/app/(app)/books/[id]/page.tsx`, `frontend/components/book/BookHero.tsx`, `frontend/lib/words.ts`, their tests
- Create: `frontend/components/book/KeepPrivate.tsx`, `KeepPrivate.module.css`, `frontend/components/book/VisitorBook.tsx`, `frontend/components/shelf/MakeSoon.tsx`, `frontend/components/shelf/views.ts`, `views.test.ts`

**Interfaces:**
- Produces (`lib/api.ts`): `LibraryBook` and `BookDetail` gain `owner_handle: string | null`, `visibility: "public" | "private"`, `mine: boolean`, `can_edit: boolean`, `can_make: boolean`, `can_see_source: boolean`; editions and jobs gain `reduced: boolean`; `listBooks(scope?: "mine" | "public")`; `setVisibility(bookId, visibility): Promise<LibraryBook>`; `listSamples()` returns `installed`, `book_id`, `edition_id`.
- Produces (`views.ts`, pure): `shelfView(me: MeState, books: LibraryBook[]): "loading" | "maker" | "member-empty" | "member" | "guest"`; `makeView(me: MeState): "loading" | "maker" | "sign-in" | "soon"` (`sign-in` only for a guest in open mode); `bookView(book): "maker" | "owner-no-make" | "visitor"` (`can_make`; `can_edit && !can_make`; else).
- Shell: the Make button (rail) and the Make circle (tab bar) render only when `me.canMake`; while `me.status` is `loading` their place is kept empty so nothing jumps.
- Shelf: maker → as today, with the padlock on the spine foot and "Private." in the volume's accessible name for a private book. Guest, or a signed-in person with no books → one stand titled `Public manga` from `listBooks("public")`, whose picked-up volume offers only `Read` (or `Continue from page N`) and `Book page`; with no public books the line `No manga to read yet.`; a signed-in member also sees the line `Making your own manga opens soon.`
- `/upload`: maker → as today (`input[type=file]` stays). `sign-in` → the sign-in dialog opens over the line `Sign in to make your own manga.` `soon` → the screen `MakeSoon` with the title `Making your own manga opens soon.` and the link `Go to my shelf`.
- Book page: `maker` → as today plus `KeepPrivate`. `visitor` → `VisitorBook`: the hero with `Book by {author} · made by @{owner_handle}`, the read button, the pages grid and the contents; no paid button, no estimate, no cost, no Keep private, no page beats switch. `owner-no-make` (cannot happen in this step; keep it equal to `visitor` plus `KeepPrivate`).
- `KeepPrivate`: a `Switch` labelled `Keep private`; off: `Off · Public, anyone with the link can read it`; on: `On · Private, only you see it` with the padlock; it calls `setVisibility` and shows a refusal as a plain line. Placement follows frames `B3BookBefore`, `B3BookChoose`, `B3BookPartial`, `B3BookFinishedPhone`, `B3ShelfPicked` (book page: before, choose, partial, finished; picked-up volume: finished only); not in the drawing, plan review, stopped or failed states.
- Sample: a guest's "read the sample" never sends a POST: with an installed public copy it links to its reader, otherwise it shows the preview only. The site owner's flow is as today.

- [ ] **Step 1: Write failing tests**: `views.test.ts` (the three pure functions over every case); static renders: the rail and tab bar without Make for a guest and a member and with it for the owner; the guest shelf stand and its two actions (no text "Resume drawing", "Generate manga", "Retry failed pages" anywhere in a guest or visitor render); `VisitorBook` (the made-by line, no paid button); `KeepPrivate` both states; the private spine's accessible name; `MakeSoon`; `hooks.test.ts` still passes for the maker view.
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** `npx tsc --noEmit && npx vitest run && npm run build` → pass (then restore `next-env.d.ts` if the build touched it).
- [ ] **Step 5: Commit** `web: only the maker sees the making controls, and Keep private`.

### Task 15: Source links, made-by lines, words for a hosted site, Delete account

**Files:**
- Modify: `frontend/components/reader/SourceDrawer.tsx`, `Reader.tsx`, `fin.ts`, `FinView.tsx`, `frontend/components/book/ContentsAbout.tsx`, `frontend/app/(reader)/books/[id]/source/page.tsx`, `frontend/components/shelf/NotFoundScreen.tsx`, `frontend/components/landing/LandingScreen.tsx`, `frontend/components/settings/SettingsScreen.tsx`, `AccountPanel.tsx`, `frontend/lib/words.ts`, `frontend/lib/api.ts`, their tests
- Create: `frontend/components/account/DeleteAccountDialog.tsx`

**Interfaces:**
- C7: the "PDF page N" links in the Sources drawer and in the contents list render only when `book.can_see_source`; the quotes and section names stay for everyone. `/books/{id}/source` for a person without access shows the 404 screen.
- Made-by: FIN and the book hero say `made by you` when `book.mine`, else `made by @{owner_handle}`.
- 404: `notFoundLine` follows `features.accounts` (the sentence `The link may be old, or the manga was made private or deleted.`). The reader's "This book is not on your shelf." becomes `This manga is not here.`; `NotFoundScreen`'s hint becomes `Check the link, or go to your shelf.`
- Hosted wording (the table B5 in scratch `step2/facts.md` lists each place): operator hints (`./start.sh`, `MINIMAX_API_KEY`, "Check that the backend is running", the FirstRun key instructions) show only when `me.user?.role === "owner"`; everyone else gets `Can't reach PanelSummary. Try again in a minute.` and `The drawing stopped on our side. Try again later.` The Settings chapters "Server status" and "Models for each step" show for the owner role only. Settings lede: `Your reading settings, your privacy and your account.` About, what leaves: `The book text and a preview of each page go to MiniMax to make the manga.` About, where the data is: `On the PanelSummary server.` The landing line "It runs on your computer. You need your own MiniMax plan and API key." is removed.
- Delete account (`lib/api.ts`: `deleteAccount(handle): Promise<void>`): in the Account panel the button `Delete account…` (hidden for the owner role, with the line `The owner account can't be deleted here.`) opens a dialog: title `Delete your account?`, the sentence `This deletes your account and the manga you made. You can't undo this.`, a field `Type @{handle} to confirm`, buttons `Cancel` and the danger button `Delete my account` (disabled until the handle matches). After it: a full page load of `/`.

- [ ] **Step 1: Write failing tests**: drawer and contents with and without `can_see_source`; FIN and hero both made-by cases (update `fin.test.ts`, `FinView.test.tsx`); `errors.test.tsx` for the 404 line; `words.test.ts` for the owner-only hints and the two new plain lines; Settings chapters for owner vs member; the delete dialog (button disabled until the handle matches; hidden for the owner).
- [ ] **Step 2: Run** → fail. **Step 3: Implement.** **Step 4: Run** `npx tsc --noEmit && npx vitest run && npm run build` → pass.
- [ ] **Step 5: Commit** `web: source links for the maker, made-by lines, and words for a hosted site`.

### Task 16: Look pass, scripts that sign in, the go-live runbook

**Files:**
- Modify: `scripts/look/account-check.mjs`, `scripts/look/shots.mjs`, `scripts/look/README.md`, `scripts/acceptance/journey.mjs`, `scripts/acceptance/ui-retry.mjs`, `scripts/acceptance/export_run.py`, `.github/workflows/live-journey.yml`, `README.md`, `docs/` pages that describe running the app
- Create: `scripts/look/visitor-check.mjs`, `docs/v0.4/STEP2-GO-LIVE.md`

**Interfaces:**
- `visitor-check.mjs` (fixture stack, every non-GET aborted): as `guest` and as `member`, at 1440×900 light and dark and 390×844 light and dark: the shelf (public stand), a public book page, the reader with the Sources drawer open, FIN, a private book's address (404 screen), `/upload`; as `owner`: the book page with Keep private in both positions (the POST is aborted; the script answers the next GET in the browser to show the other position) and the picked-up finished volume. It fails when any of these texts is on a guest or member screen: `Generate manga`, `Draw the pages`, `Resume drawing`, `Retry failed pages`, `Draw this page again`, `Continue with the next section`, `PDF page`, `MINIMAX`, `./start.sh`. Same size, overflow and focus checks as `account-check.mjs`.
- Acceptance scripts (edited, NEVER run in this step: they spend money): `journey.mjs` and `ui-retry.mjs` take `--session-file <path>` (the file made by `python -m app.dev_session owner --out …`), add the cookie to the browser context for the web host, send it as a `Cookie` header on their own API reads, and send `Origin` on their own writes; their defaults use `localhost` for both web and API. `export_run.py` takes the same file. `live-journey.yml` makes the file with `DEV_SESSIONS=1` before the journey and passes it.
- `docs/v0.4/STEP2-GO-LIVE.md`: the steps to take step 2 live, each with a check and an undo, with no secret and no private address in the file: (1) back up the database; (2) add the settings to the server's env file: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (the public callback address), `WEB_ORIGIN`, `OWNER_EMAIL`, `SIGNUP_MODE`; (3) deploy; (4) `python -m app.migrate step2`, read the counts, then `--apply`; (5) remove the write password on `/api/` in the proxy and add a request limit on `/api/auth/google/start`; (6) the owner signs in and checks that the books are there and private and the sample is public; (7) in a private window: the shelf shows only public manga, a private book's address is the 404 screen, `/api/docs` is 404; (8) when `SIGNUP_MODE=open`: switch the Google app to "In production". It also says what a deploy without step 4 does (nothing leaks: books with no owner are private; the owner sees them after signing in).

- [ ] **Step 1:** Write `visitor-check.mjs`; run it and `account-check.mjs` and every other look script on the fixture stack → 0 FAIL, zero unexpected non-GET; save the screenshots to the `--out` folder; `./stop.sh`; the four ports are free.
- [ ] **Step 2:** Edit the acceptance scripts and the workflow; `node --check` each `.mjs`, `python -m py_compile` the `.py`; do not run them.
- [ ] **Step 3:** Write the runbook and update the README (sign-in settings, `localhost`, the dev session tool, the migration).
- [ ] **Step 4:** `cd backend && .venv/bin/python -m pytest tests -q`; `cd frontend && npx tsc --noEmit && npx vitest run && npm run build` → all pass.
- [ ] **Step 5: Commit** `dev: visitor look check, scripts that sign in, and the go-live steps`.
- [ ] **Step 6: Pull request D** "Step 2d: ownership in the interface" into `release/v0.4`. CI green, whole-PR review, screenshots to the owner, merge. Then the final whole-branch review of step 2.
