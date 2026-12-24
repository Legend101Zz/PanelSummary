"""PanelSummary API.

Upload a PDF, press Generate, read the manga. Generation runs in the job
runner (``python -m app.runner``) through the agent worker (MiniMax via the
sealed Pi harness); this process only stores and serves.
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse

from app import relay_socket
from app.api.auth import router as auth_router
from app.api.cards import router as cards_router
from app.api.editions import router as editions_router
from app.api.feed import router as feed_router
from app.api.library import router as library_router
from app.api.relay import RelayDoor
from app.api.relay import router as relay_router
from app.api.reports import router as reports_router
from app.api.status import router as status_router
from app.api.samples import router as samples_router
from app.body_limit import BodyLimitMiddleware
from app.db import close_db, init_db
from app.links import NoStoreMiddleware
from app.origin import OriginCheckMiddleware
from app.pdf_pages import PageNotShown, PdfNotRead
from app.pdf_process import PdfBusy, PdfTooHeavy, stopped_with_the_service
from app.refusals import short_refusal
from app.settings import get_settings

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)
# The database driver's own command log (DEBUG) quotes every query, with the emails, states and tokens in
# them. Whatever level the root logger is given, that stays off.
logging.getLogger("pymongo").setLevel(logging.WARNING)
# The same for the server's own logs: at DEBUG and below they quote what goes over a WebSocket (app/api/relay.py).
for _server_log in ("uvicorn.error", "uvicorn.asgi"):
    logging.getLogger(_server_log).addFilter(lambda record: record.levelno > logging.DEBUG)


def _look_at_own_keys() -> None:
    """Own keys need the limits for sockets and one process. A server without them goes on running, with own keys closed."""
    mode = get_settings().own_key
    if mode == "off":
        return
    if relay_socket.in_force:
        logger.info("OWN_KEY is %s: the open tabs are in the memory of this API, so it must run as one process", mode)
        return
    get_settings().own_key = "off"  # in this process, so that whatever asks finds them closed
    logger.error(
        "OWN_KEY is %s, but own keys stay closed, because this API was not started by app.serve, which holds the limits for sockets "
        "and runs one process. Everything else works. Start it with: python -m app.serve --host HOST --port PORT",
        mode,
    )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db()
    get_settings().pdf_dir.mkdir(parents=True, exist_ok=True)
    _look_at_own_keys()
    with stopped_with_the_service():
        yield
    close_db()


if "*" in get_settings().cors_origins_list:
    # Credentials are allowed, so the browser must be told exact origins; a star would let any site in.
    raise RuntimeError("CORS_ORIGINS must list exact origins, not *.")

_docs = {} if get_settings().api_docs else {"docs_url": None, "redoc_url": None, "openapi_url": None}
app = FastAPI(title="PanelSummary API", version="3.0.0", lifespan=lifespan, **_docs)
# The last middleware added is the outermost: CORS answers preflight requests and decorates every
# response, then the Origin check refuses writes from other sites before any route runs, then the body limit
# refuses a large body before FastAPI parses it. The worker's calls for the relay go in at a door in front of the last two.
# The innermost looks at what the routes themselves answer: no cache keeps what a secret link can change.
app.add_middleware(NoStoreMiddleware)
app.add_middleware(BodyLimitMiddleware)
app.add_middleware(OriginCheckMiddleware)
app.add_middleware(RelayDoor)
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins_list,
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],  # every header a page asks for by name, X-Share-Link (app/links.py) among them
)
app.add_exception_handler(RequestValidationError, short_refusal)


@app.exception_handler(PdfTooHeavy)
async def page_too_heavy(_request: Request, _error: PdfTooHeavy) -> JSONResponse:
    return JSONResponse({"detail": "This page is too heavy to show."}, status_code=422)


@app.exception_handler(PageNotShown)
async def page_not_shown(_request: Request, error: PageNotShown) -> JSONResponse:
    logger.warning("a page of a PDF could not be shown: %s", error)
    return JSONResponse({"detail": "This page can't be shown."}, status_code=422)


@app.exception_handler(PdfNotRead)
async def pdf_not_read(_request: Request, error: PdfNotRead) -> PlainTextResponse:
    """What any other fault of the server answers. It is caught here because the log of those names the file."""
    logger.error("a stored PDF could not be read, written or removed: %s", error)
    return PlainTextResponse("Internal Server Error", status_code=500)


@app.exception_handler(PdfBusy)
async def too_many_pages(_request: Request, _error: PdfBusy) -> JSONResponse:
    return JSONResponse({"detail": "Too many pages are being drawn right now. Try again in a moment."}, status_code=503)


app.include_router(library_router)
app.include_router(editions_router)
app.include_router(feed_router)
app.include_router(cards_router)
app.include_router(relay_router)
app.include_router(reports_router)
app.include_router(status_router)
app.include_router(samples_router)
# Both addresses answer, and both are needed. In production nginx strips "/api/", so requests arrive here as
# /auth/... . On the local stack there is no proxy, so the browser (and Google's registered local redirect,
# http://localhost:8000/api/auth/google/callback) arrives as /api/auth/... . Do not drop either mount.
app.include_router(auth_router, prefix="/auth")
app.include_router(auth_router, prefix="/api/auth")


@app.get("/health")
async def health() -> dict:
    return {"status": "ok", "at": datetime.now(timezone.utc).isoformat()}
