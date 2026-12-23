"""Runtime configuration for the PanelSummary backend (API + job runner).

Values come from the process environment first, then ``backend/.env``.
The backend never holds the MiniMax key: only the agent worker process does.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import PositiveInt, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]

# Models the worker accepts (D2). The per-goal defaults below are the measured policy (D13,
# 2026-10-09): Flash for plan and pages, M3 for the book understanding. M3 stays the fallback.
ALLOWED_MODELS = ("MiniMax-M3", "MiniMax-M3.1-Flash-Preview", "MiniMax-M2.7-highspeed", "MiniMax-M2.7")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # --- storage ---
    mongodb_url: str = "mongodb://127.0.0.1:27017"
    db_name: str = "panelsummary"
    storage_dir: str = str(REPO_ROOT / "storage")
    max_pdf_size_mb: int = 60
    uploads_per_day: int = 5  # books a person may add in one UTC day; the site owner has no limit
    # With less free room than this no upload is taken, and with less than twice this no page picture of a book is kept.
    min_free_disk_gb: float = 5.0

    # --- v0.1 size limits (D19). Generate refuses a book above either limit; upload stays open.
    # Evidence: the largest book run end to end has 68 PDF pages and 16,159 words.
    # Each limit is that figure plus 8 % (words) or 10 % (pages). See docs/launch/T3-scope.md.
    # Override with MAX_PDF_PAGES and MAX_SOURCE_WORDS.
    max_pdf_pages: int = 75
    max_source_words: int = 17500

    # --- HTTP ---
    cors_origins: str = "http://localhost:3100"

    # --- sign-in (v0.4 step 2). Google is configured when both the id and the secret are set.
    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = "http://localhost:8000/api/auth/google/callback"
    web_origin: str = "http://localhost:3100"
    owner_email: str = ""  # the one address that signs in as the owner (case-insensitive); empty = nobody
    signup_mode: Literal["owner", "open"] = "owner"  # "owner": only the owner may sign up; "open": anyone
    # Who may make manga: "owner": only the site owner; "open": every signed-in person, on their own manga. A member's
    # run is made in the free lane. The job runner claims a free run only while this is "open".
    making: Literal["owner", "open"] = "owner"
    # Free pages: a member's runs on the site's own key. The site owner has none of these limits.
    free_pages_per_account: int = 10  # accepted pages, for life
    free_runs_per_day: int = 1  # free runs a person may start in one UTC day
    free_goes_on_per_day: int = 5  # how often a person may resume or redraw with free pages in one UTC day
    free_daily_usd: float = 10.0  # what all free runs together may cost in one UTC day; 0 closes the free lane
    own_key_starts_per_day: int = 10  # how often a person may start or go on with their own model key in one UTC day
    # A person's own model key: who may draw with one (app/relay.py). "off": nobody; "owner": only the site owner; "open": every
    # signed-in person. They stay closed when the API was not started by `python -m app.serve` (app/main.py).
    own_key: Literal["off", "owner", "open"] = "off"
    relay_tab_wait_seconds: float = 8.0  # how long a call waits for a tab
    relay_ack_seconds: float = 5.0  # how long a tab may take to say that it has a call
    relay_silence_seconds: float = 300.0  # how long a tab may say nothing in the middle of one
    relay_max_concurrency: PositiveInt = 4  # how many calls the worker takes at once on own keys: the number it is given itself
    cookie_secure: bool = True  # the session cookie is Secure; local development turns it off
    api_docs: bool = False  # serve /docs and /openapi.json

    # --- agent worker (the MiniMax harness) ---
    agent_worker_url: str = "http://127.0.0.1:8788"
    agent_worker_token: str = ""
    agent_call_timeout_seconds: float = 1800.0  # above the longest goal timeout (understanding: 25 min)

    # --- generation policy (recorded on every edition) ---
    understanding_model: str = "MiniMax-M3.1-Flash-Preview"
    understanding_thinking: str = "low"
    plan_model: str = "MiniMax-M3.1-Flash-Preview"
    plan_thinking: str = "off"  # Flash cannot turn thinking off: the harness sends adaptive effort low
    page_model: str = "MiniMax-M3.1-Flash-Preview"
    page_thinking: str = "off"  # same; with M3 pages, "off" is also the right retry level (see below)
    page_vision: bool = True
    page_concurrency: int = 4
    page_attempts: int = 2
    # A retry escalates the thinking level, per goal (D13). Understanding keeps "low" (it never
    # runs below low). Plan and pages retry at "medium" on Flash. If a page goal is switched back
    # to MiniMax-M3, set PAGE_RETRY_THINKING=off: a retry at "low" was cut off by runaway thinking
    # in 6 of 7 recorded M3 runs (F1).
    # RETRY_THINKING (the old single setting) stays as a fallback for the plan and page goals
    # when their own variable is not set. It does not change the understanding retry.
    understanding_retry_thinking: str = "medium"
    plan_retry_thinking: str | None = None
    page_retry_thinking: str | None = None
    retry_thinking: str | None = None

    # --- plan review (D24): when true, a new edition stops after the plan and waits for approval,
    # unless the request says otherwise. Off by default: the v0.1 flow does not change.
    plan_review_default: bool = False

    # --- job runner ---
    job_lease_seconds: int = 90
    job_poll_seconds: float = 1.5

    @field_validator("understanding_model", "plan_model", "page_model")
    @classmethod
    def _model_is_allowed(cls, value: str) -> str:
        if value not in ALLOWED_MODELS:
            raise ValueError(f"model {value!r} is not allowed; use one of {', '.join(ALLOWED_MODELS)}")
        return value

    @model_validator(mode="after")
    def _resolve_retry_thinking(self) -> "Settings":
        fallback = self.retry_thinking or "medium"
        if self.plan_retry_thinking is None:
            self.plan_retry_thinking = fallback
        if self.page_retry_thinking is None:
            self.page_retry_thinking = fallback
        return self

    def policy_fields(self) -> dict:
        """Per-goal model, thinking and retry thinking, as recorded on an edition (D13)."""
        return {
            "understanding_model": self.understanding_model,
            "understanding_thinking": self.understanding_thinking,
            "understanding_retry_thinking": self.understanding_retry_thinking,
            "plan_model": self.plan_model,
            "plan_thinking": self.plan_thinking,
            "plan_retry_thinking": self.plan_retry_thinking,
            "page_model": self.page_model,
            "page_thinking": self.page_thinking,
            "page_retry_thinking": self.page_retry_thinking,
            "page_vision": self.page_vision,
            "page_attempts": self.page_attempts,
            # kept for readers of older editions: the page goal's retry level
            "retry_thinking": self.page_retry_thinking,
        }

    @property
    def google_configured(self) -> bool:
        return bool(self.google_client_id and self.google_client_secret)

    @property
    def pdf_dir(self) -> Path:
        return Path(self.storage_dir) / "pdfs"

    @property
    def cache_dir(self) -> Path:
        return Path(self.storage_dir) / "cache"

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
