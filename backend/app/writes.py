"""Writes to rows that somebody may delete while a request or a job is still running.

``Document.save()`` in Beanie is an upsert: it brings a deleted row back. ``write_fields`` only updates.
"""

from __future__ import annotations

from beanie import Document
from pydantic import BaseModel


class RowGone(Exception):
    """The row was deleted. Nothing was written."""


async def write_fields(document: Document, **fields) -> None:
    """Set these attributes on the object and on its row. Never inserts; raises ``RowGone`` when there is no row.
    ``updated_at`` is the caller's to pass."""
    for key, value in fields.items():
        setattr(document, key, value)
    stored = {key: value.model_dump() if isinstance(value, BaseModel) else value for key, value in fields.items()}
    result = await type(document).get_motor_collection().update_one({"_id": document.id}, {"$set": stored})
    if result.matched_count == 0:
        raise RowGone()
