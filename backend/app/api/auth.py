"""Sign in with Google: the two browser-facing routes.

``GET /google/start`` sends the person to Google. ``GET /google/callback`` is where Google sends them back;
it always answers a 302 to our own site (``web_origin`` plus the ``next`` stored by ``start``), whatever went
wrong, and it always clears the flow cookie.

The redirect address given to Google is the setting ``google_redirect_uri``. No address is ever built from
the incoming request.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
from dataclasses import dataclass
from datetime import timedelta
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict
from starlette.responses import RedirectResponse

from app import access, accounts, deletion, free_pages, google, relay, samples
from app.documents import AuthFlow, User, as_utc, utcnow
from app.sessions import (
    clear_session_cookie,
    create_session,
    end_session,
    flow_cookie_name,
    session_cookie_name,
    set_session_cookie,
)
from app.settings import get_settings

log = logging.getLogger(__name__)
router = APIRouter()

FLOW_SECONDS = 600
_STATE_MAX = 200  # a real state is 43 characters


def _flow_hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _redirect(url: str) -> RedirectResponse:
    response = RedirectResponse(url, status_code=302)
    response.headers["Cache-Control"] = "no-store"
    return response


def _flow_cookie_attributes() -> dict:
    return {"path": "/", "secure": get_settings().cookie_secure, "httponly": True, "samesite": "lax"}


@router.get("/google/start")
async def start(next_path: Optional[str] = Query(None, alias="next")):
    settings = get_settings()
    if not settings.google_configured:
        raise HTTPException(status_code=503, detail="Sign-in with Google is not set up on this server.")
    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    flow_value = secrets.token_urlsafe(32)  # held by this browser only; the database keeps its hash
    verifier, challenge = google.pkce_pair()
    await AuthFlow(
        id=state,
        flow_hash=_flow_hash(flow_value),
        code_verifier=verifier,
        nonce=nonce,
        next=google.safe_next(next_path),
        created_at=utcnow(),
    ).insert()
    response = _redirect(google.auth_url(state, challenge, nonce))
    response.set_cookie(flow_cookie_name(), flow_value, max_age=FLOW_SECONDS, **_flow_cookie_attributes())
    return response


@dataclass
class _Outcome:
    next: str = "/"
    word: str = "failed"  # "ok", "failed" or "closed"
    session_token: Optional[str] = None


def _with_signin(path: str, word: Optional[str]) -> str:
    """Take every signin=... piece out of the query of a path (the fragment and other pieces stay), then add
    signin=<word> when there is a word. `next` comes from a link anyone can make, so a piece in it is never
    trusted: after a good sign-in (no word) none is left, after any other outcome exactly one is."""
    path, hash_, fragment = path.partition("#")
    path, question, query = path.partition("?")
    pieces = [piece for piece in query.split("&") if piece and not piece.startswith("signin=")]
    if word is not None:
        pieces.append(f"signin={word}")
    return f"{path}?{'&'.join(pieces)}{hash_}{fragment}" if pieces else f"{path}{hash_}{fragment}"


async def _finish(outcome: _Outcome, state: Optional[str], code: Optional[str], error: Optional[str], flow_cookie: Optional[str]) -> None:
    if not state or len(state) > _STATE_MAX:
        return
    # One use: the row is read and deleted in one step, so two requests with one state cannot both get it.
    row = await AuthFlow.get_motor_collection().find_one_and_delete({"_id": state})
    if row is None:
        return
    outcome.next = google.safe_next(row.get("next"))
    if (utcnow() - as_utc(row["created_at"])) > timedelta(seconds=FLOW_SECONDS):  # MongoDB may not have removed it yet
        return
    if not flow_cookie or not hmac.compare_digest(_flow_hash(flow_cookie).encode("ascii"), str(row["flow_hash"]).encode("ascii")):
        return
    if error or not code:
        return
    id_token = await google.exchange_code(code, row["code_verifier"])
    claims = google.read_id_token(id_token, nonce=row["nonce"], now=utcnow())
    result = await accounts.person_from_google(claims, utcnow())
    if result.outcome == "closed":
        outcome.word = "closed"
    elif result.outcome == "ok" and result.user is not None:
        token = await create_session(str(result.user.id), utcnow())
        if await User.get(result.user.id) is None:  # the account was deleted while this sign-in ran
            await end_session(token)
            return
        outcome.session_token = token
        outcome.word = "ok"
        log.info("sign-in ok user=%s", result.user.id)


@router.get("/google/callback")
async def callback(
    request: Request,
    state: Optional[str] = None,
    code: Optional[str] = None,
    error: Optional[str] = None,
):
    outcome = _Outcome()
    try:
        await _finish(outcome, state, code, error, request.cookies.get(flow_cookie_name()))
    except Exception as exc:  # whatever goes wrong, the person gets the plain "failed" answer
        # One line, the class name only: the message or traceback may hold the code, a token or an address.
        log.warning("sign-in failed (%s)", type(exc).__name__)
        outcome.word, outcome.session_token = "failed", None
    else:
        if outcome.word != "ok":
            log.info("sign-in %s", outcome.word)
    path = _with_signin(outcome.next, None if outcome.word == "ok" else outcome.word)
    response = _redirect(get_settings().web_origin.rstrip("/") + path)
    response.delete_cookie(flow_cookie_name(), **_flow_cookie_attributes())
    if outcome.word == "ok" and outcome.session_token:
        set_session_cookie(response, outcome.session_token)
    return response


# --- who am I, profile, sign out ---


async def _free_view(user: Optional[User]) -> Optional[dict]:
    """What is left of the free pages. None for a guest and for the site owner, who has no limit."""
    if user is None or access.is_site_owner(user):
        return None
    now = utcnow()
    limit, left = get_settings().free_pages_per_account, free_pages.pages_left(user)
    _, goes_on_left = await free_pages.left_today(user, now)
    return {
        "limit": limit,
        "used": limit - left,
        "left": left,
        "goes_on_left": goes_on_left,
        "resets_at": free_pages.next_reset(now).isoformat(),
    }


@router.get("/me")
async def me(request: Request, response: Response) -> dict:
    """Who is asking. A guest, or a dead cookie, is `user: null` (never an error). A signed-in person gets
    the session cookie sent again, so its 30 days run from today."""
    user = await access.current_user(request)
    settings = get_settings()
    response.headers["Cache-Control"] = "no-store"
    token = request.cookies.get(session_cookie_name())
    if user is not None and token:
        set_session_cookie(response, token)
    can_make, own_key = access.can_make(user), access.can_use_own_key(user)
    return {
        "user": accounts.user_view(user, utcnow()) if user is not None else None,
        "signup": settings.signup_mode,
        "google": settings.google_configured,
        "making": settings.making,
        "can_make": can_make,
        "free": await _free_view(user),
        "own_key": own_key and can_make,  # whether they can start with one
        # their run on a key of their own that is at work or waits: the page answers its calls (app/relay.py)
        "own_key_run": await relay.run_of(str(user.id)) if own_key else None,
        # the delete route refuses a row whose STORED role is owner, whatever the owner address says now,
        # and a row that owns the installed sample
        "can_delete": user is not None and user.role != "owner" and not await samples.owns_installed_sample(user),
    }


class ProfileBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = None
    handle: Optional[str] = None
    default_visibility: Optional[Literal["public", "private"]] = None
    welcomed: Optional[bool] = None


def _checked_name(raw: str) -> str:
    name = accounts.valid_name(raw)
    if name is None:
        raise HTTPException(status_code=422, detail=accounts.NAME_SENTENCE)
    return name


@router.post("/me")
async def update_profile(body: ProfileBody, request: Request, response: Response) -> dict:
    """Change the name, handle, default visibility or welcomed flag. Every field is checked before anything
    is written, so a refused one leaves the person exactly as they were."""
    user = access.require_user(await access.current_user(request))
    response.headers["Cache-Control"] = "no-store"
    now = utcnow()
    name = _checked_name(body.name) if body.name is not None else None
    handle = accounts.normalize_handle(body.handle) if body.handle is not None else None
    if handle is not None:
        problem = accounts.handle_problem(handle)
        if problem:
            raise HTTPException(status_code=422, detail=problem)
        try:
            await accounts.change_handle(user, handle, now)
        except accounts.HandleError as error:
            raise HTTPException(status_code=422, detail=error.reason) from None
    changes: dict = {}
    if name is not None:
        changes["name"] = name
    if body.default_visibility is not None:
        changes["default_visibility"] = body.default_visibility
    if body.welcomed is not None:
        changes["welcomed"] = body.welcomed
    if handle is not None:
        changes["welcomed"] = True  # choosing a handle is what the welcome step asks for
    if changes:
        await User.get_motor_collection().update_one({"_id": user.id}, {"$set": changes})
    fresh = await User.get(user.id)
    if fresh is None:  # the account was deleted meanwhile
        raise HTTPException(status_code=401, detail="Sign in first.")
    return accounts.user_view(fresh, now)


@router.post("/signout")
async def sign_out(request: Request, response: Response) -> dict:
    """End this browser's session and drop the cookie. A guest gets the same answer."""
    await end_session(request.cookies.get(session_cookie_name()))
    clear_session_cookie(response)
    response.headers["Cache-Control"] = "no-store"
    return {"ok": True}


class DeleteBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    handle: str


@router.post("/delete")
async def delete_me(body: DeleteBody, request: Request, response: Response) -> dict:
    """Delete the signed-in person's account (``deletion.delete_account``): the person, their sessions and all that
    names them. Processed books are kept with no owner; the others are deleted. The person types their handle to
    confirm. The owner account is not deleted here: the stored role is what is checked, so a row that was ever the
    owner's is never lost by mistake. A row that owns the installed sample is refused too: after the owner address
    changes, the old row is a member that still holds the sample."""
    user = access.require_user(await access.current_user(request))
    if user.role == "owner":
        raise HTTPException(status_code=409, detail="The owner account can't be deleted here.")
    if await samples.owns_installed_sample(user):
        raise HTTPException(status_code=409, detail="This account holds the site's sample book, so it can't be deleted here.")
    if accounts.normalize_handle(body.handle) != user.handle:
        raise HTTPException(status_code=422, detail="Type your handle to confirm.")
    await deletion.delete_account(user)
    clear_session_cookie(response)
    response.headers["Cache-Control"] = "no-store"
    return {"ok": True}
