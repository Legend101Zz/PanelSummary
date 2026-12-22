"""The runner's sweep: what a deletion that stopped half way left behind, and nothing else.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time

import pytest

from helpers import make_user, run_scenario
from test_kept_books import _processed_book
from test_ownership import _insert_book
from test_preflight import needs_mongo


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sweep", OWNER_EMAIL="owner@example.test")


def _file_of(folder, name: str, *, hours_old: float = 2.0):
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_bytes(b"%PDF-1.7 x")
    then = time.time() - hours_old * 3600
    os.utime(path, (then, then))
    return path


@needs_mongo
def test_the_books_of_a_person_who_is_not_there_are_let_go(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.deletion import sweep_storage
        from app.documents import KeptBook, LibraryBook

        site_owner = await make_user("owner")
        gone = await make_user("member", handle="leaving", email="writer@example.test")
        stays = await make_user("member")
        read, *_ = await _processed_book(gone, title="private words")
        unread = await _insert_book(gone, "private", with_pdf=True)
        ownerless = await _insert_book(None, with_pdf=True)
        of_owner = await _insert_book(site_owner, with_pdf=True)
        of_other = await _insert_book(stays, with_pdf=True)
        for book in (read, unread):
            os.utime(book.pdf_path, (0, 0))
        await gone.delete()

        caplog.set_level(logging.INFO)
        await sweep_storage()
        left = {book.id for book in await LibraryBook.find_all().to_list()}
        assert left == {ownerless.id, of_owner.id, of_other.id}
        assert [kept.id for kept in await KeptBook.find_all().to_list()] == [read.id]
        assert os.path.isfile(read.pdf_path) and not os.path.exists(unread.pdf_path)
        assert "kept=1 deleted=1" in caplog.text
        for private in ("private words", read.pdf_hash, unread.pdf_hash, str(gone.id), str(tmp_path)):
            assert private not in caplog.text, private

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_only_files_no_book_holds_go_and_only_from_the_two_folders(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import sweep_storage
        from app.documents import KeptBook
        from app.settings import get_settings

        pdfs, cache = get_settings().pdf_dir, get_settings().cache_dir
        book = await _insert_book(await make_user("member"), with_pdf=True)
        os.utime(book.pdf_path, (0, 0))
        await KeptBook(id=book.id.__class__(), pdf_hash="b" * 64, pdf_path=str(pdfs / f"{'b' * 64}.pdf"), page_count=1, word_count=1,
                       parser="test", kept_at=book.created_at).insert()

        unheld = "a" * 64
        goes = [
            _file_of(pdfs, f"{unheld}.pdf"),
            _file_of(pdfs, f"{unheld}.pdf.0123abcd.part"),
            _file_of(pdfs, f"{'b' * 64}.pdf.0123abcd.part"),  # half a copy: no row can use it
            _file_of(pdfs, f"{unheld}.pdf.0123abcd.gone"),
        ]
        stays = [
            _file_of(pdfs, f"{'b' * 64}.pdf"),  # a kept book
            _file_of(pdfs, f"{'c' * 64}.pdf", hours_old=0.5),  # an upload on its way
            _file_of(pdfs, f"{'c' * 64}.pdf.0123abcd.part", hours_old=0),
            _file_of(pdfs, "notes.txt"),
            _file_of(tmp_path / "storage", f"{unheld}.pdf"),
            _file_of(tmp_path / "elsewhere", f"{unheld}.pdf"),
        ]
        (pdfs / f"{'d' * 64}.pdf").symlink_to(stays[-1])
        # the only copy of a kept book's file, set aside by a deletion that was killed
        (pdfs / f"{'b' * 64}.pdf").rename(pdfs / f"{'b' * 64}.pdf.0123abcd.gone")
        stays[0] = pdfs / f"{'b' * 64}.pdf.0123abcd.gone"
        os.utime(stays[0], (0, 0))

        folders = {name: cache / name for name in (str(book.id), "0" * 24, "sample-andersen-0123", "other")}
        for folder in folders.values():
            _file_of(folder, "page-1.png", hours_old=0)

        await sweep_storage()
        assert [path.name for path in goes if path.exists()] == []
        assert [path.name for path in stays if not path.is_file()] == []
        assert os.path.isfile(book.pdf_path) and (pdfs / f"{'d' * 64}.pdf").is_symlink()
        assert sorted(p.name for p in cache.iterdir()) == sorted([str(book.id), "sample-andersen-0123", "other"])

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_database_with_nobody_or_nothing_in_it_takes_nothing(monkeypatch, tmp_path):
    """More likely the wrong database, or one that is being restored, than a site where all of it is left over."""

    async def scenario():
        from app.deletion import sweep_storage
        from app.documents import LibraryBook
        from app.settings import get_settings

        file = _file_of(get_settings().pdf_dir, f"{'a' * 64}.pdf")
        pictures = _file_of(get_settings().cache_dir / ("0" * 24), "page-1.png")
        await sweep_storage()
        assert file.is_file() and pictures.is_file()  # not one book, not one kept book

        gone = await make_user("member")
        book = await _insert_book(gone, with_pdf=True)
        await gone.delete()
        await sweep_storage()
        assert await LibraryBook.get(book.id) is not None  # not one person

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_runner_sweeps_at_its_start_and_again_later(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.jobs import runner

        swept = []

        async def sweep():
            swept.append(time.monotonic())
            if len(swept) == 1:
                raise OSError(13, "Permission denied", str(tmp_path / "private-name"))

        async def database_is_open():
            return None

        monkeypatch.setattr(runner, "init_db", database_is_open)
        monkeypatch.setattr(runner, "sweep_storage", sweep)
        monkeypatch.setattr(runner.get_settings(), "job_poll_seconds", 0.01)
        assert runner.SWEEP_EVERY_S == 24 * 60 * 60
        running = asyncio.create_task(runner.run_forever())
        await asyncio.sleep(0.2)
        assert len(swept) == 1  # once a day, and a failed one does not stop the runner
        monkeypatch.setattr(runner, "SWEEP_EVERY_S", 0)
        running.cancel()
        swept.clear()
        running = asyncio.create_task(runner.run_forever())
        await asyncio.sleep(0.2)
        running.cancel()
        assert len(swept) > 2
        assert "private-name" not in caplog.text

    _run(monkeypatch, tmp_path, scenario)
