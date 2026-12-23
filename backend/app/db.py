"""Mongo + Beanie initialisation shared by the API and the job runner."""

from __future__ import annotations

from beanie import init_beanie
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import OperationFailure

from app.documents import DOCUMENTS, ONE_OPEN_EDITION, ONE_RUN
from app.settings import get_settings

_client: AsyncIOMotorClient | None = None


async def init_db() -> AsyncIOMotorClient:
    global _client
    settings = get_settings()
    if _client is None:
        _client = AsyncIOMotorClient(settings.mongodb_url, tz_aware=True)
        try:
            await init_beanie(database=_client[settings.db_name], document_models=DOCUMENTS)
        except OperationFailure as error:
            if not any(name in str(error) for name in (ONE_OPEN_EDITION, ONE_RUN)):
                raise
            close_db()
            raise RuntimeError(
                "The database holds rows that a new unique index does not allow. "
                "Run python -m app.migrate step3 to see which rows stand in the way."
            ) from error
    return _client


def close_db() -> None:
    global _client
    if _client is not None:
        _client.close()
        _client = None
