"""Client for the agent worker (the sealed Pi + MiniMax harness).

The backend never talks to MiniMax itself. Every model call goes through the
worker, which returns the accepted artifact plus the measured trace.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

import httpx

from app.settings import get_settings


class WorkerUnavailable(RuntimeError):
    """The worker could not be reached or refused the call (retryable)."""

    sent = False  # set by the caller of a run: whether a try of it may have reached the model


class WorkerNotSent(WorkerUnavailable):
    """The call never started at the worker: nothing was sent to the model and nothing was paid."""


class NoRelayRuns(WorkerNotSent):
    """The worker has no way in for runs on a person's own key: it was not restarted since there are such runs, or it was
    given no ``RELAY_URL``."""


class WorkerBusy(WorkerNotSent):
    """Every place of our own worker is taken. A limit of the model provider is not this: it comes back as the
    outcome of a run (``PROVIDER_LIMIT``)."""


@dataclass
class WorkerOutcome:
    state: str  # SUCCEEDED | FAILED | CANCELLED
    result: Optional[dict[str, Any]]
    error: Optional[dict[str, Any]]
    trace: Optional[dict[str, Any]]


def _headers() -> dict[str, str]:
    token = get_settings().agent_worker_token
    if len(token) < 32:
        raise WorkerNotSent("AGENT_WORKER_TOKEN is not configured for the backend")
    return {"authorization": f"Bearer {token}"}


async def run_goal(
    goal_type: str,
    run_id: str,
    payload: dict[str, Any],
    *,
    model: str,
    thinking: str,
    vision: bool = False,
    relay: Optional[dict[str, str]] = None,
) -> WorkerOutcome:
    """One goal. ``relay`` (``{pair, ticket}``) sends its model calls to the tab of the person who has the key. Such a run
    has an address of its own at the worker: one that knows nothing of ``relay`` would draw it with the site's key."""
    settings = get_settings()
    body = {
        "goal_type": goal_type,
        "run_id": run_id,
        "input": payload,
        "model": model,
        "thinking": thinking,
        "vision": vision,
    }
    path = "/internal/v2/runs"
    if relay is not None:
        path, body["relay"] = "/internal/v2/relay-runs", relay
    try:
        async with httpx.AsyncClient(timeout=settings.agent_call_timeout_seconds) as client:
            response = await client.post(f"{settings.agent_worker_url}{path}", json=body, headers=_headers())
    except (httpx.ConnectError, httpx.ConnectTimeout) as error:
        raise WorkerNotSent(f"agent worker unreachable: {error.__class__.__name__}") from error
    except httpx.HTTPError as error:
        raise WorkerUnavailable(f"agent worker unreachable: {error.__class__.__name__}") from error
    if response.status_code == 429 and _error_code(response) == "AT_CAPACITY":
        raise WorkerBusy("agent worker busy (429)")
    if relay is not None and response.status_code == 404:
        raise NoRelayRuns("the agent worker has no /internal/v2/relay-runs: restart it, and give it RELAY_URL")
    if response.status_code != 200:
        kind = WorkerNotSent if _never_started(response) else WorkerUnavailable
        if response.status_code in (429, 502, 503):
            raise kind(f"agent worker busy ({response.status_code})")
        said = f": {response.text[:300]}" if relay is None else ""  # it can quote the request, and there is the ticket
        raise kind(f"agent worker HTTP {response.status_code}{said}")
    data = response.json()
    return WorkerOutcome(
        state=data.get("state", "FAILED"),
        result=data.get("result"),
        error=data.get("error"),
        trace=data.get("trace"),
    )


def _error_code(response: httpx.Response) -> Optional[str]:
    try:
        return response.json()["error"]["code"]
    except (ValueError, KeyError, TypeError):
        return None


def _never_started(response: httpx.Response) -> bool:
    """Whether the answer proves that our worker turned the call away before a run of it began. These are its own
    answers and those of its web server, Fastify (apps/agent-worker/test/server.test.ts holds it to them): a wrong
    token, a bad request, a body it did not read, an unknown address, and a worker that is shutting down. Any other
    answer may come from in between, or from after the model was asked: that call may have been paid for."""
    try:
        body = response.json()
    except ValueError:
        return False
    if not isinstance(body, dict):
        return False
    status, code = response.status_code, str(body.get("code"))
    if (status, _error_code(response)) in ((401, "UNAUTHORIZED"), (400, "BAD_REQUEST")):
        return True
    if status in (400, 413, 415):
        return code.startswith("FST_ERR_CTP_")
    if status == 404:
        return str(body.get("message")).startswith("Route POST:")
    return status == 503 and body == {"error": "Service Unavailable", "message": "Service Unavailable", "statusCode": 503}


async def cancel_run(run_id: str) -> None:
    settings = get_settings()
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            await client.post(f"{settings.agent_worker_url}/internal/v2/runs/{run_id}/cancel", headers=_headers())
    except (httpx.HTTPError, WorkerUnavailable):
        pass


async def egress() -> dict[str, int]:
    settings = get_settings()
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.get(f"{settings.agent_worker_url}/internal/v2/egress", headers=_headers())
    response.raise_for_status()
    return response.json().get("hosts", {})
