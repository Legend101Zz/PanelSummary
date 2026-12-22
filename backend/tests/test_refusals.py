"""A refused request is answered with a short list.

FastAPI's own answer carries every error with the value that was sent, so a 64 KB body of wrong entries came
back as megabytes and held the one API process while it was encoded. No database is needed: the body is
checked before the route runs.
"""

from __future__ import annotations

import asyncio
import json
import string
from itertools import islice, product

from fastapi.exceptions import RequestValidationError

from helpers import api_client

GENERATE = f"/books/{'a' * 24}/editions"
JSON_TYPE = {"content-type": "application/json"}


def _post(path: str, body: str):
    from app.main import app

    assert len(body) <= 64 * 1024, "the body limit would answer, not the checks"

    async def scenario():
        async with api_client(app) as api:
            return await api.post(path, content=body, headers=JSON_TYPE)

    return asyncio.run(scenario())


def _short(answer) -> list[dict]:
    """The errors of an answer that is short and has the shape the frontend reads (``detail[].msg``)."""
    assert answer.status_code == 422, answer.text[:300]
    assert len(answer.content) < 4 * 1024, len(answer.content)
    detail = answer.json()["detail"]
    assert all(set(error) == {"type", "loc", "msg"} and isinstance(error["msg"], str) and error["msg"] for error in detail)
    return detail


def test_a_long_list_of_wrong_entries_gives_ten_errors():
    detail = _short(_post(GENERATE, '{"section_ids":[' + ",".join(["1"] * 32749) + "]}"))
    assert len(detail) == 10
    assert detail[0] == {"type": "string_type", "loc": ["body", "section_ids", 0], "msg": "Input should be a valid string"}


def test_many_unknown_keys_give_ten_errors():
    keys = dict.fromkeys(("".join(k) for k in islice(product(string.ascii_letters, repeat=3), 8000)), 0)
    assert len(keys) == 8000
    detail = _short(_post("/auth/me", json.dumps(keys, separators=(",", ":"))))
    assert len(detail) == 10 and detail[0]["msg"] == "Extra inputs are not permitted"


def test_what_was_sent_is_not_sent_back():
    answer = _post(GENERATE, json.dumps({"section_ids": "MARKER" * 100, "review_plan": "MARKER"}))
    assert len(_short(answer)) == 2 and "MARKER" not in answer.text


def test_a_key_from_the_body_is_cut():
    detail = _short(_post("/auth/me", json.dumps({"k" * 5000: 0})))
    assert detail[0]["loc"] == ["body", "k" * 100]


def test_a_key_with_half_a_character_gives_no_500():
    """A lone surrogate cannot be sent back: FastAPI's own answer, which echoed it, failed."""
    detail = _short(_post("/auth/me", '{"a\\ud800": 0}'))
    assert [(error["type"], error["loc"]) for error in detail] == [("string_unicode", ["body"])]


def test_what_cannot_be_turned_into_json_gives_no_500():
    from app.refusals import short_refusal

    error = {"type": "x", "loc": ("body",), "msg": "No.", "input": b"\xff", "ctx": {"error": object()}, "url": "u"}
    answer = asyncio.run(short_refusal(None, RequestValidationError([error])))
    assert (answer.status_code, json.loads(answer.body)) == (422, {"detail": [{"type": "x", "loc": ["body"], "msg": "No."}]})
