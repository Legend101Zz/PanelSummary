"""Sign in with Google: the authorization-code flow with PKCE, run by this server.

The browser only ever carries the `state`, the one-time `code` and our own cookies. The code is exchanged
for an id token by this server, in a request it makes itself to Google's token endpoint.

Nothing here logs. Error messages hold fixed text only: an answer from Google may hold secrets.
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
from dataclasses import dataclass
from datetime import datetime
from typing import Optional
from urllib.parse import quote, unquote, urlencode, urlsplit

import httpx

from app.documents import as_utc
from app.settings import get_settings

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
ISSUERS = ("https://accounts.google.com", "accounts.google.com")
SCOPES = "openid email profile"

_NEXT = re.compile(r"/(?!/)[^\\\x00-\x1f\x7f]{0,511}")
_BASE64URL = re.compile(r"[A-Za-z0-9_-]+={0,2}")


class GoogleError(Exception):
    """Google's answer cannot be used. The message is fixed text: it never quotes what Google sent."""


@dataclass(frozen=True)
class GoogleClaims:
    sub: str
    email: str
    email_verified: bool
    name: str
    picture: Optional[str]


def pkce_pair() -> tuple[str, str]:
    """A PKCE (verifier, challenge): 64 URL-safe characters, and the base64url SHA-256 of them without padding."""
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    return verifier, challenge


def auth_url(state: str, challenge: str, nonce: str) -> str:
    """The address that sends the browser to Google. `redirect_uri` is always the setting, never the request."""
    settings = get_settings()
    query = {
        "client_id": settings.google_client_id,
        "redirect_uri": settings.google_redirect_uri,
        "response_type": "code",
        "scope": SCOPES,
        "state": state,
        "nonce": nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    return f"{AUTH_URL}?{urlencode(query, quote_via=quote)}"


def _payload_of(id_token: str) -> dict:
    parts = id_token.split(".") if isinstance(id_token, str) else []
    if len(parts) != 3 or not all(parts):
        raise GoogleError("Google sent an id token that cannot be read.")
    middle = parts[1]
    try:
        if not _BASE64URL.fullmatch(middle):
            raise ValueError("not base64url")
        middle = middle.rstrip("=")
        payload = json.loads(base64.urlsafe_b64decode(middle + "=" * (-len(middle) % 4)).decode("utf-8"))
    except (ValueError, RecursionError):  # bad base64 (binascii.Error), bad UTF-8 and bad JSON are all ValueErrors
        raise GoogleError("Google sent an id token that cannot be read.") from None
    if not isinstance(payload, dict):
        raise GoogleError("Google sent an id token that cannot be read.")
    return payload


def read_id_token(id_token: str, *, nonce: str, now: datetime) -> GoogleClaims:
    """The claims of an id token, after the checks that matter for our sign-in.

    The signature is NOT checked, on purpose: the token is read only from the body of our own TLS request to
    Google's token endpoint in the same call, never from the browser. Only Google (the other end of that
    TLS connection) could have put it there.
    """
    payload = _payload_of(id_token)
    if payload.get("iss") not in ISSUERS:
        raise GoogleError("The id token is from another issuer.")
    client_id = get_settings().google_client_id
    audience = payload.get("aud")
    if isinstance(audience, list):
        audience = audience[0] if len(audience) == 1 else None
    if not client_id or not isinstance(audience, str) or audience != client_id:
        raise GoogleError("The id token is for another client.")
    expires = payload.get("exp")
    if isinstance(expires, bool) or not isinstance(expires, (int, float)) or not expires > as_utc(now).timestamp():
        raise GoogleError("The id token has expired.")
    sent_nonce = payload.get("nonce")
    if not nonce or not isinstance(sent_nonce, str) or sent_nonce != nonce:
        raise GoogleError("The id token is for another sign-in.")
    if payload.get("email_verified") is not True:
        raise GoogleError("Google has not verified this email address.")
    sub, email = payload.get("sub"), payload.get("email")
    if not isinstance(sub, str) or not sub or not isinstance(email, str) or not email.strip():
        raise GoogleError("The id token has no person in it.")
    if not email.isascii():  # the raw value, before strip(): strip() also removes non-ASCII spaces. And str.lower() could fold a letter such as the Kelvin sign into a plain "k"
        raise GoogleError("The email address is not plain ASCII.")
    name, picture = payload.get("name"), payload.get("picture")
    return GoogleClaims(
        sub=sub,
        email=email.strip(),
        email_verified=True,
        name=name if isinstance(name, str) else "",
        picture=picture if isinstance(picture, str) and picture.startswith("https://") and len(picture) <= 2048 else None,
    )


async def exchange_code(code: str, verifier: str, *, transport: Optional[httpx.AsyncBaseTransport] = None) -> str:
    """Swap the one-time code for an id token (a form-encoded POST to Google). Any other answer is a GoogleError.

    `transport` is for tests only (an ``httpx.MockTransport``): no real call is made then."""
    settings = get_settings()
    form = {
        "grant_type": "authorization_code",
        "code": code,
        "code_verifier": verifier,
        "client_id": settings.google_client_id,
        "client_secret": settings.google_client_secret,
        "redirect_uri": settings.google_redirect_uri,
    }
    try:
        async with httpx.AsyncClient(timeout=10.0, transport=transport) as client:
            response = await client.post(TOKEN_URL, data=form)
    except httpx.HTTPError:  # timeouts and network errors; the message may name an address, so it is dropped
        raise GoogleError("Google could not be reached.") from None
    if response.status_code != 200:
        raise GoogleError("Google did not accept the sign-in code.")
    try:
        body = response.json()
    except ValueError:
        raise GoogleError("Google answered in a form that cannot be read.") from None
    id_token = body.get("id_token") if isinstance(body, dict) else None
    if not isinstance(id_token, str) or not id_token:
        raise GoogleError("Google did not send an id token.")
    return id_token


def safe_next(raw: Optional[str]) -> str:
    """Where to send the person after sign-in: a path on our own site, or "/".

    Allowed only: one leading "/", then no second "/", no backslash and no control character, at most
    512 characters; when parsed as an address it has no scheme and no host; and no "." or ".." segment."""
    if not isinstance(raw, str) or not _NEXT.fullmatch(raw):
        return "/"
    try:
        parts = urlsplit(raw)
    except ValueError:
        return "/"
    if parts.scheme or parts.netloc:
        return "/"
    # A "." or ".." segment can turn "/.//h" into "//h" in the browser. Whole segments only, on the path
    # (before "?" and "#"), as written and after percent-decoding once.
    path = re.split(r"[?#]", raw, maxsplit=1)[0]
    for text in (path, unquote(path)):
        if any(segment in (".", "..") for segment in text.split("/")):
            return "/"
    return raw
