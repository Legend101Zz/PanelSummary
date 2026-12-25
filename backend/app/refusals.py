"""A refused request is answered with a short list.

FastAPI's own answer to a request that fails its checks carries every error, each with the value that was sent:
a 64 KB body of wrong entries, from anyone, came back as megabytes and held the one API process while it was
encoded. This answer keeps the first ``MAX_ERRORS`` errors and only what a person reads: ``type``, ``loc``
and ``msg``.
"""

from __future__ import annotations

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

MAX_ERRORS = 10
_LOC_MAX = 100  # a part of `loc` may be a key from the body


async def short_refusal(request: Request, error: RequestValidationError) -> JSONResponse:
    detail = [
        {"type": one["type"], "loc": [part[:_LOC_MAX] if isinstance(part, str) else part for part in one["loc"]], "msg": one["msg"]}
        for one in error.errors()[:MAX_ERRORS]
    ]
    return JSONResponse({"detail": detail}, status_code=422)
