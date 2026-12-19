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
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Request
from starlette.responses import RedirectResponse

from app import accounts, google
from app.documents import AuthFlow, as_utc, utcnow
from app.sessions import create_session, set_session_cookie
from app.settings import get_settings

log = logging.getLogger(__name__)
router = APIRouter()

FLOW_COOKIE = "ps_flow"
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
    response.set_cookie(FLOW_COOKIE, flow_value, max_age=FLOW_SECONDS, **_flow_cookie_attributes())
    return response


@dataclass
class _Outcome:
    next: str = "/"
    word: str = "failed"  # "ok", "failed" or "closed"
    session_token: Optional[str] = None


def _with_signin(path: str, word: str) -> str:
    """Add signin=<word> to the query of a path (kept before a fragment, replacing an earlier signin)."""
    path, hash_, fragment = path.partition("#")
    path, question, query = path.partition("?")
    pieces = [piece for piece in query.split("&") if piece and not piece.startswith("signin=")]
    pieces.append(f"signin={word}")
    return f"{path}?{'&'.join(pieces)}{hash_}{fragment}"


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
        outcome.session_token = await create_session(str(result.user.id), utcnow())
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
        await _finish(outcome, state, code, error, request.cookies.get(FLOW_COOKIE))
    except Exception as exc:  # whatever goes wrong, the person gets the plain "failed" answer
        # Only the class name: the message or traceback may hold the code, a token or an address.
        log.warning("sign-in failed (%s)", type(exc).__name__)
        outcome.word, outcome.session_token = "failed", None
    if outcome.word == "failed":
        log.info("sign-in failed")
    elif outcome.word == "closed":
        log.info("sign-in closed")
    path = outcome.next if outcome.word == "ok" else _with_signin(outcome.next, outcome.word)
    response = _redirect(get_settings().web_origin.rstrip("/") + path)
    response.delete_cookie(FLOW_COOKIE, **_flow_cookie_attributes())
    if outcome.word == "ok" and outcome.session_token:
        set_session_cookie(response, outcome.session_token)
    return response
