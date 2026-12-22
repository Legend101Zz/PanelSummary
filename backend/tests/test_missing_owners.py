"""The runner's look for books whose owner is not there. Nothing searches a folder for files to remove.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time

from helpers import make_user, run_scenario
from test_kept_books import _processed_book
from test_ownership import _insert_book
from test_preflight import needs_mongo


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sweep", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_the_books_of_a_person_who_is_not_there_are_let_go(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.deletion import let_go_books_of_missing_owners
        from app.documents import KeptBook, LibraryBook

        site_owner = await make_user("owner")
        gone = await make_user("member", handle="leaving", email="writer@example.test")
        stays = await make_user("member")
        read, *_ = await _processed_book(gone, title="private words")
        unread = await _insert_book(gone, "private", with_pdf=True)
        ownerless = await _insert_book(None, with_pdf=True)
        of_owner = await _insert_book(site_owner, with_pdf=True)
        of_other = await _insert_book(stays, with_pdf=True)
        await gone.delete()

        caplog.set_level(logging.INFO)
        await let_go_books_of_missing_owners()
        left = {book.id for book in await LibraryBook.find_all().to_list()}
        assert left == {ownerless.id, of_owner.id, of_other.id}
        assert [kept.id for kept in await KeptBook.find_all().to_list()] == [read.id]
        assert os.path.isfile(read.pdf_path) and not os.path.exists(unread.pdf_path)
        assert "books of missing owners: kept=1 deleted=1" in caplog.text
        for private in ("private words", read.pdf_hash, unread.pdf_hash, str(gone.id), str(tmp_path)):
            assert private not in caplog.text, private

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_database_with_nobody_in_it_lets_go_of_nothing(monkeypatch, tmp_path):
    """More likely the wrong database, or one that is being restored, than a site everybody left."""

    async def scenario():
        from app.deletion import let_go_books_of_missing_owners
        from app.documents import LibraryBook

        gone = await make_user("member")
        book = await _insert_book(gone, with_pdf=True)
        await gone.delete()
        await let_go_books_of_missing_owners()
        assert await LibraryBook.get(book.id) is not None and os.path.isfile(book.pdf_path)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_files_of_another_database_stay(monkeypatch, tmp_path):
    """One storage folder, two databases: a PDF that no row here names is somebody's."""

    async def scenario():
        from app.deletion import delete_book, let_go_books_of_missing_owners
        from app.settings import get_settings

        folder = get_settings().pdf_dir
        folder.mkdir(parents=True, exist_ok=True)
        theirs = [folder / f"{'a' * 64}.pdf", folder / f"{'a' * 64}.pdf.{'0' * 32}.gone", folder / f"{'a' * 64}.pdf.{'1' * 32}.part"]
        for file in theirs:
            file.write_bytes(b"%PDF-1.7 x")
            os.utime(file, (0, 0))
        pictures = get_settings().cache_dir / ("0" * 24)
        pictures.mkdir(parents=True)

        stays = await make_user("member")
        gone = await make_user("member", handle="leaving", email="writer@example.test")
        await _insert_book(gone, with_pdf=True)
        unrelated = await _insert_book(stays, with_pdf=True)
        await gone.delete()
        await let_go_books_of_missing_owners()  # the runner's look, at its start
        await delete_book(unrelated)
        assert sorted(folder.iterdir()) == sorted(theirs) and pictures.is_dir()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_runner_looks_at_its_start_and_again_later(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.jobs import runner

        looked = []

        async def look():
            looked.append(time.monotonic())
            if len(looked) == 1:
                raise OSError(13, "Permission denied", str(tmp_path / "private-name"))

        async def database_is_open():
            return None

        monkeypatch.setattr(runner, "init_db", database_is_open)
        monkeypatch.setattr(runner, "let_go_books_of_missing_owners", look)
        monkeypatch.setattr(runner.get_settings(), "job_poll_seconds", 0.01)
        assert runner.OWNER_CHECK_EVERY_S == 24 * 60 * 60
        running = asyncio.create_task(runner.run_forever())
        await asyncio.sleep(0.2)
        assert len(looked) == 1  # once a day, and a failed one does not stop the runner
        monkeypatch.setattr(runner, "OWNER_CHECK_EVERY_S", 0)
        running.cancel()
        looked.clear()
        running = asyncio.create_task(runner.run_forever())
        await asyncio.sleep(0.2)
        running.cancel()
        assert len(looked) > 2
        assert "private-name" not in caplog.text

    _run(monkeypatch, tmp_path, scenario)
