"""A fault of the disk at a stored PDF is a fault of the server: a 500, and a log that says what failed and names no
file. What was asked for is not half done, and works once the disk does.

The reading and drawing of a PDF is in test_page_images.py. Needs a MongoDB at $TEST_MONGODB_URL.
"""

from __future__ import annotations

import contextlib
import errno
import hashlib
import logging
import os

import pytest

from helpers import api_client, make_user, owner_client, run_scenario, sign_in, untitled_pdf
from test_ownership import _insert_book
from test_preflight import needs_mongo

FOLDERS = pytest.mark.parametrize(
    "folder, mode",
    [("pdfs", 0), ("pdfs", 0o500), ("", 0)],
    ids=["the folder can't be read", "it can't be written", "the one above can't be read"],
)


def _run(monkeypatch, tmp_path, caplog, scenario):
    caplog.set_level(logging.INFO, logger="app")
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_faults", OWNER_EMAIL="owner@example.test")


def _pdfs():
    from app.settings import get_settings

    folder = get_settings().pdf_dir
    folder.mkdir(parents=True, exist_ok=True)
    return folder


@contextlib.contextmanager
def _rights(folder: str, mode: int):
    """``pdfs``, or with no name the storage folder it is in, has these rights only."""
    path = _pdfs() if folder else _pdfs().parent
    before = path.stat().st_mode
    path.chmod(mode)
    try:
        yield
    finally:
        path.chmod(before)


def _is_a_fault_that_names_no_file(answer, caplog, tmp_path, *private, what="Permission denied"):
    assert (answer.status_code, answer.text) == (500, "Internal Server Error")
    [said] = [r for r in caplog.records if r.name.startswith("app.") and r.levelno >= logging.ERROR]
    assert what in said.getMessage()
    for name in (str(tmp_path), *private):
        assert name not in caplog.text, name


def _upload(api, pdf: bytes):
    return api.post("/upload", files={"file": ("Example diary.pdf", pdf, "application/pdf")})


async def _an_upload(monkeypatch, tmp_path, caplog, trouble, what):
    from app.documents import LibraryBook
    from app.main import app

    pdf = untitled_pdf()
    async with await owner_client(app) as api:
        with trouble:
            answer = await _upload(api, pdf)
        _is_a_fault_that_names_no_file(answer, caplog, tmp_path, hashlib.sha256(pdf).hexdigest(), "diary", what=what)
        assert list(_pdfs().iterdir()) == []  # nor half a file
        assert await LibraryBook.find_all().count() == 0
        assert (await _upload(api, pdf)).status_code == 200


@needs_mongo
@FOLDERS
def test_an_upload_that_cannot_be_stored(monkeypatch, tmp_path, caplog, folder, mode):
    async def scenario():
        await _an_upload(monkeypatch, tmp_path, caplog, _rights(folder, mode), "Permission denied")

    _run(monkeypatch, tmp_path, caplog, scenario)


@needs_mongo
def test_an_upload_whose_last_step_fails(monkeypatch, tmp_path, caplog):
    @contextlib.contextmanager
    def broken_disk():
        def fails(old, new):
            raise OSError(errno.EIO, os.strerror(errno.EIO), str(old), None, str(new))

        with monkeypatch.context() as patch:
            patch.setattr(os, "replace", fails)
            yield

    async def scenario():
        await _an_upload(monkeypatch, tmp_path, caplog, broken_disk(), "Input/output error")

    _run(monkeypatch, tmp_path, caplog, scenario)


@needs_mongo
@FOLDERS
def test_a_deletion_that_cannot_remove_the_pdf_keeps_the_book(monkeypatch, tmp_path, caplog, folder, mode):
    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app

        member = await make_user("member", handle="reader")
        book = await _insert_book(member, "private", title="Example diary", with_pdf=True)
        [pdf] = _pdfs().iterdir()
        async with api_client(app, token=await sign_in(member)) as api:
            with _rights(folder, mode):
                answer = await api.post("/auth/delete", json={"handle": "reader"})
            _is_a_fault_that_names_no_file(answer, caplog, tmp_path, pdf.stem, "diary", "reader")
            assert pdf.is_file() and list(_pdfs().iterdir()) == [pdf]
            assert await LibraryBook.get(book.id) and await User.get(member.id)

            assert (await api.post("/auth/delete", json={"handle": "reader"})).status_code == 200
        assert list(_pdfs().iterdir()) == []
        assert not await LibraryBook.get(book.id) and not await User.get(member.id)

    _run(monkeypatch, tmp_path, caplog, scenario)


@needs_mongo
@FOLDERS
def test_a_sample_whose_pdf_cannot_be_stored_is_not_installed(monkeypatch, tmp_path, caplog, folder, mode):
    async def scenario():
        from app import samples
        from app.documents import LibraryBook
        from app.main import app

        info = samples.sample_info("andersen")
        async with await owner_client(app) as api:
            with _rights(folder, mode):
                answer = await api.post("/samples/andersen")
            _is_a_fault_that_names_no_file(answer, caplog, tmp_path, info.pdf_hash, str(info.directory))
            assert await LibraryBook.find_all().count() == 0
            assert (await api.post("/samples/andersen")).status_code == 200

    _run(monkeypatch, tmp_path, caplog, scenario)
