"""Page images: answered as plain bytes without ``Range`` support, and drawn in the PDF process.

``FileResponse`` of this Starlette version takes a long time over a long ``Range`` header, from anyone who may
see the page. The process itself is tested in test_pdf_process.py.
The database tests need a MongoDB at $TEST_MONGODB_URL and are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import errno
import hashlib
import logging
import os
import pathlib
import shutil
import signal
import sys
import threading
import time

import fitz
import pytest

from app.pdf_pages import render_pdf_page
from app.pdf_process import PdfBusy, in_pdf_process
from helpers import api_client, heavy_pdf, make_user, owner_client, run_scenario, sign_in, untitled_pdf
from test_ownership import _insert_book, _pdf
from test_pdf_process import (
    draw_and_keep,
    draw_from_a_broken_disk,
    ended_by_the_system,
    gone,
    hold_each_draw,
    never_ends,
    never_ends_with,
    new_line,
    note,
    there,
)
from test_preflight import needs_mongo


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_images", OWNER_EMAIL="owner@example.test")


async def _page_url() -> str:
    from app.documents import User

    book = await _insert_book(await User.find_one(User.role == "owner"), with_pdf=True)
    return f"/books/{book.id}/pdf/page/1"


@needs_mongo
@pytest.mark.parametrize("wanted", ["bytes=" + "1" * 8000, "bytes=0-3"], ids=["8000 digits", "four bytes"])
def test_a_range_header_gets_the_whole_image(monkeypatch, tmp_path, wanted):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            url = await _page_url()
            drawn = await api.get(url)
            again = await api.get(url, headers={"Range": wanted})  # from the cache
        assert drawn.status_code == 200 and drawn.content.startswith(b"\x89PNG")
        assert (again.status_code, again.content) == (200, drawn.content)
        for answer in (drawn, again):
            assert answer.headers["content-type"] == "image/png"
            assert answer.headers["content-length"] == str(len(drawn.content))
            assert answer.headers["cache-control"] == "private, no-cache"
            assert "Cookie" in answer.headers["vary"]
            assert "content-range" not in answer.headers and "accept-ranges" not in answer.headers

    _run(monkeypatch, tmp_path, scenario)


def _long_pdf(pages: int) -> bytes:
    """Cut after three tenths it still opens, and its last pages are blank."""
    with fitz.open() as doc:
        for number in range(pages):
            page = doc.new_page()
            for line in range(40):
                page.insert_text((72, 60 + 17 * line), f"page {number} line {line} " + hashlib.sha256(b"%d %d" % (number, line)).hexdigest()[:40])
        return doc.tobytes(deflate=False)


@needs_mongo
def test_a_page_of_a_cut_pdf_is_shown_right_once_the_pdf_is_repaired(monkeypatch, tmp_path):
    """What was drawn from the cut file is kept neither here nor in the browser. What the release before kept goes."""

    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app
        from app.settings import get_settings

        pdf = _long_pdf(12)
        async with await owner_client(app) as api:
            owner = await User.find_one(User.role == "owner")
            book = await _insert_book(owner, pdf_hash=hashlib.sha256(pdf).hexdigest(), with_pdf=True)
            rows, path, cache = LibraryBook.get_motor_collection(), pathlib.Path(book.pdf_path), get_settings().cache_dir / str(book.id)
            await rows.update_one({"_id": book.id}, {"$set": {"page_count": 0, "counted_pages": 5}})  # counted in the cut file
            path.write_bytes(pdf[: len(pdf) * 3 // 10])
            page = f"/books/{book.id}/pdf/page/5"
            blank = await api.get(page)
            assert blank.status_code == 200 and blank.headers["cache-control"] == "no-store" and "etag" not in blank.headers
            assert not list(tmp_path.rglob("page-*.png"))
            cache.mkdir(parents=True, exist_ok=True)
            (cache / "page-5-2.0.png").write_bytes(b"blank")
            (cache / "page-6-2.0.heavy").touch()

            answer = await api.post("/upload", files={"file": ("book.pdf", pdf, "application/pdf")})
            assert answer.json()["cached"] and path.read_bytes() == pdf and not cache.exists()
            assert (await api.get(f"/books/{book.id}/pdf/info")).json()["total_pages"] == 12
            whole = tmp_path / "whole.pdf"
            whole.write_bytes(pdf)
            for number in (5, 6, 12):
                right = await api.get(f"/books/{book.id}/pdf/page/{number}")
                assert right.content == render_pdf_page(whole, number) != blank.content
                assert right.headers["cache-control"] == "private, no-cache" and right.headers["etag"]
                assert (cache / f"page-{number}-2.0.png").read_bytes() == right.content

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_is_asked_about_again_and_answered_304_only_to_who_may_still_see_it(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app
        from app.settings import get_settings

        other = await make_user("member", email="writer@example.test", handle="writer")
        async with await owner_client(app) as api:
            url = await _page_url()
            drawn = await api.get(url)
            etag = drawn.headers["etag"]
            book = await LibraryBook.find_one()
            assert book.pdf_hash in etag and "page-1-2.0.png" in etag
            assert "/" not in etag and str(tmp_path) not in etag

            shutil.rmtree(get_settings().cache_dir)  # so that a picture drawn again would be seen
            for named in (etag, f"W/{etag}", f'"other", {etag}'):
                again = await api.get(url, headers={"If-None-Match": named})
                assert (again.status_code, again.content) == (304, b""), named
                assert again.headers["etag"] == etag
                assert again.headers["cache-control"] == "private, no-cache"
                assert "Cookie" in again.headers["vary"]
            assert not list(get_settings().cache_dir.rglob("*.png"))
            assert (await api.get(url, headers={"If-None-Match": '"other"'})).status_code == 200
            missing = url.replace("page/1", "page/999")
            assert (await api.get(missing, headers={"If-None-Match": etag})).status_code == 404

        async with api_client(app) as guest:
            answer = await guest.get(url, headers={"If-None-Match": etag})
            assert answer.status_code == 404
        await book.set({"visibility": "public"})
        async with api_client(app, token=await sign_in(other)) as api:  # may read the manga, not the PDF
            answer = await api.get(url, headers={"If-None-Match": etag})
            assert answer.status_code == 404
        async with api_client(app) as guest:
            answer = await guest.get(url, headers={"If-None-Match": etag})
            assert answer.status_code == 404

        owner = await User.find_one(User.role == "owner")
        async with api_client(app, token=await sign_in(owner)) as api:
            await book.delete()
            assert (await api.get(url, headers={"If-None-Match": etag})).status_code == 404

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_cached_image_that_disappears_is_drawn_again_and_is_read_in_a_thread(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            url = await _page_url()
            drawn = await api.get(url)
            real, readers = pathlib.Path.read_bytes, []

            def gone_before_the_read(path):
                if path.name.startswith("page-"):
                    readers.append(threading.current_thread())
                    path.unlink()
                return real(path)

            monkeypatch.setattr(pathlib.Path, "read_bytes", gone_before_the_read)
            again = await api.get(url)
        assert readers and threading.main_thread() not in readers
        assert (again.status_code, again.content) == (200, drawn.content)
        assert len(list((tmp_path / "storage").rglob("page-1-*.png"))) == 1

    _run(monkeypatch, tmp_path, scenario)


# --- the PDF process draws, beside the API ---

SAMPLE_PAGE = "/samples/andersen/pdf/page/1"
TOO_HEAVY = (422, {"detail": "This page is too heavy to show."})
NOT_SHOWN = (422, {"detail": "This page can't be shown."})


class _Gate:
    """Holds every draw in the PDF process until `open()`. Counts the calls that were made and the draws that began."""

    def __init__(self, monkeypatch, tmp_path):
        from app.api import library, samples

        self.folder, self.calls = tmp_path / "gate", 0
        self.folder.mkdir()

        async def held(function, *args, limit_s):
            self.calls += 1
            return await in_pdf_process(hold_each_draw, self.folder, function, *args, limit_s=limit_s)

        for module in (library, samples):
            monkeypatch.setattr(module, "in_pdf_process", held)

    async def wait_for_a_draw(self):
        await there(self.folder / "draws")

    async def wait_for_calls(self, number):
        async with asyncio.timeout(5):
            while self.calls < number:
                await asyncio.sleep(0.005)

    def open(self):
        (self.folder / "open").touch()

    def draws(self) -> int:
        return len((self.folder / "draws").read_text().splitlines())


def _no_pdf_is_opened(monkeypatch):
    from app.api import library, samples

    async def refuse(*_args, **_kwargs):
        pytest.fail("the PDF was opened")

    for module in (library, samples):
        monkeypatch.setattr(module, "in_pdf_process", refuse)


async def _give(book, pdf: bytes) -> None:
    """The book holds this PDF, stored under its own hash as an upload does it."""
    pdf_hash = hashlib.sha256(pdf).hexdigest()
    path = pathlib.Path(book.pdf_path).with_name(f"{pdf_hash}.pdf")
    path.write_bytes(pdf)
    await book.set({"pdf_hash": pdf_hash, "pdf_path": str(path)})


async def _book(**fields):
    from app.documents import User

    return await _insert_book(await User.find_one(User.role == "owner"), with_pdf=True, **fields)


def _cache_of(book) -> pathlib.Path:
    from app.settings import get_settings

    return get_settings().cache_dir / str(book.id)


@needs_mongo
@pytest.mark.parametrize("which", ["book", "sample"])
def test_another_request_is_answered_while_a_page_is_drawn(monkeypatch, tmp_path, which):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            url = await _page_url() if which == "book" else SAMPLE_PAGE
            gate = _Gate(monkeypatch, tmp_path)
            drawing = asyncio.create_task(api.get(url))
            await gate.wait_for_a_draw()
            assert (await api.get("/health")).status_code == 200
            assert not drawing.done()
            gate.open()
            assert (await drawing).content.startswith(b"\x89PNG")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_api_never_opens_a_pdf_itself(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            url, unread = await _page_url(), await _book(title="Not read yet")
            await unread.set({"page_count": 0})
            monkeypatch.setattr(fitz, "open", lambda *a, **k: pytest.fail("the API opened the PDF"))
            asked = [url, url.replace("page/1", "info"), f"/books/{unread.id}/pdf/page/1", f"/books/{unread.id}/pdf/info", SAMPLE_PAGE]
            answers = await asyncio.gather(*(api.get(one) for one in asked))
        assert [a.status_code for a in answers] == [200] * 5
        assert [answers[n].json()["total_pages"] for n in (1, 3)] == [1, 1]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_picture_drawn_while_a_request_waited_is_not_drawn_again(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            url = await _page_url()
            gate = _Gate(monkeypatch, tmp_path)
            both = [asyncio.create_task(api.get(url)) for _ in range(2)]
            await gate.wait_for_calls(2)
            gate.open()
            first, second = await asyncio.gather(*both)
        assert first.content == second.content and first.content.startswith(b"\x89PNG")
        assert gate.draws() == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_number_the_book_does_not_have_is_404_before_the_pdf_is_opened(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            url = await _page_url()
            _no_pdf_is_opened(monkeypatch)
            for number in ("2", "9" * 400):
                answer = await api.get(url.replace("page/1", f"page/{number}"))
                assert (answer.status_code, answer.json()) == (404, {"detail": "Page out of range"}), number[:10]
            assert (await api.get(url.replace("page/1", "page/" + "9" * 5000))).status_code == 422
            for number in ("0", "-1"):
                answer = await api.get(url.replace("page/1", f"page/{number}"))
                assert (answer.status_code, answer.json()) == (400, {"detail": "Bad page number"})

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_whose_pages_were_never_counted_is_counted_from_the_pdf(monkeypatch, tmp_path):
    """A book that is not read yet, or could not be, has page_count 0; its PDF pages are still shown."""

    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            await book.set({"page_count": 0})
            url = f"/books/{book.id}/pdf/page"
            assert (await api.get(f"{url}/1")).status_code == 200
            assert (await api.get(f"{url}/2")).status_code == 404
            assert (await api.get(f"{url}/{'9' * 400}")).status_code == 404

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("how", ["delete_book", "keep_book"])
def test_a_book_that_goes_while_its_page_is_drawn_leaves_no_image(monkeypatch, tmp_path, how):
    async def scenario():
        from app import deletion
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            gate = _Gate(monkeypatch, tmp_path)
            drawing = asyncio.create_task(api.get(f"/books/{book.id}/pdf/page/1"))
            await gate.wait_for_a_draw()
            await getattr(deletion, how)(book)
            gate.open()
            answer = await drawing
        assert (answer.status_code, answer.json()) == (404, {"detail": "Book not found"})
        assert not _cache_of(book).exists()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_image_written_between_the_two_removals_of_a_deletion_goes_too(monkeypatch, tmp_path):
    """The image request may see the book row still there after the deletion has removed the cache folder."""

    async def scenario():
        from app import deletion
        from app.main import app  # noqa: F401

        await make_user("owner")
        book = await _book()
        real, late = shutil.rmtree, []

        def then_an_image_is_written(path, **kwargs):
            real(path, **kwargs)
            if not late:
                late.append(1)
                _cache_of(book).mkdir(parents=True)
                (_cache_of(book) / "page-1-2.0.png").write_bytes(b"late")

        monkeypatch.setattr(deletion.shutil, "rmtree", then_an_image_is_written)
        await deletion.delete_book(book)
        assert late and not _cache_of(book).exists()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_removed_while_the_request_waits_is_404(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            first, second = await _book(), await _book(title="Another")
            gate = _Gate(monkeypatch, tmp_path)
            ahead = asyncio.create_task(api.get(f"/books/{first.id}/pdf/page/1"))
            await gate.wait_for_a_draw()
            behind = asyncio.create_task(api.get(f"/books/{second.id}/pdf/page/1"))
            await gate.wait_for_calls(2)
            pathlib.Path(second.pdf_path).unlink()
            gate.open()
            assert (await ahead).status_code == 200
            assert (await behind).status_code == 404

    _run(monkeypatch, tmp_path, scenario)


# --- a page that is too heavy, and too many at once ---


async def _heavy_book(monkeypatch):
    """The time limit is short from here on. It also holds for what a new child has to load before it draws: on a busy
    machine that takes longer, so nothing that must succeed may be asked for under it."""
    from app.api import library

    monkeypatch.setattr(library, "PAGE_LIMIT_S", 0.5)
    book = await _book()
    await _give(book, heavy_pdf())
    return book


@needs_mongo
def test_a_page_that_is_too_heavy_is_tried_once(monkeypatch, tmp_path):
    """The first request waits for the time limit. A request in the line behind it, and any later one, is answered
    from the marker in the book's cache folder, for a day."""

    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            with monkeypatch.context() as short_limit:
                book = await _heavy_book(short_limit)
                url = f"/books/{book.id}/pdf/page/1"
                both = [asyncio.create_task(api.get(url)) for _ in range(2)]
                assert (await api.get("/health")).status_code == 200
                assert not any(one.done() for one in both)  # while the page is being tried
                for answer in await asyncio.gather(*both):
                    assert (answer.status_code, answer.json()) == TOO_HEAVY
            assert [(p.name, p.stat().st_size) for p in _cache_of(book).iterdir()] == [("page-1-2.0.heavy", 0)]
            marker = _cache_of(book) / "page-1-2.0.heavy"
            with monkeypatch.context() as patch:
                _no_pdf_is_opened(patch)
                for almost_a_day in (0, 23.9 * 3600):
                    _made_before(marker, almost_a_day)
                    again = await api.get(f"{url}?scale=1.0")  # an old address: there is one scale
                    assert (again.status_code, again.json()) == TOO_HEAVY
            _made_before(marker, 24.1 * 3600)
            await _give(book, _pdf())
            assert (await api.get(url)).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


def _made_before(marker: pathlib.Path, seconds: float) -> None:
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()
    then = time.time() - seconds
    os.utime(marker, (then, then))


@needs_mongo
def test_after_three_heavy_pages_the_whole_book_is_too_heavy(monkeypatch, tmp_path):
    """Only what is drawn already is still shown. A marker older than a day does not count."""

    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            await book.set({"page_count": 9})
            await _give(book, _pages(9))
            url, folder = f"/books/{book.id}/pdf/page", _cache_of(book)
            assert (await api.get(f"{url}/1")).status_code == 200
            for page, before in ((2, 0), (3, 0), (4, 25 * 3600)):
                _made_before(folder / f"page-{page}-2.0.heavy", before)
            assert (await api.get(f"{url}/5")).status_code == 200  # two of them, and an old one

            gate = _Gate(monkeypatch, tmp_path)
            ahead = asyncio.create_task(api.get(f"{url}/6"))
            await gate.wait_for_a_draw()
            behind = asyncio.create_task(api.get(f"{url}/7"))
            await gate.wait_for_calls(2)
            _made_before(folder / "page-4-2.0.heavy", 0)  # while both were asked for already
            gate.open()
            assert (await ahead).status_code == 200
            assert ((await behind).status_code, (await behind).json()) == TOO_HEAVY
            assert not (folder / "page-7-2.0.heavy").exists()  # it was never tried
            assert gate.draws() == 1

            _no_pdf_is_opened(monkeypatch)
            for page, answer in ((1, 200), (5, 200), (6, 200), (7, 422), (8, 422)):
                assert (await api.get(f"{url}/{page}")).status_code == answer, page

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_whose_pages_are_heavy_to_count_is_tried_once(monkeypatch, tmp_path):
    async def scenario():
        from app.api import library
        from app.main import app
        from app.pdf_pages import unless_tried

        async with await owner_client(app) as api:
            book = await _book()
            await book.set({"page_count": 0})
            # first the child loads what it needs: under the short limit it could be ended before it counts its try
            await in_pdf_process(unless_tried, tmp_path / "none", note, tmp_path / "notes", "loaded", limit_s=8)
            monkeypatch.setattr(library, "PAGE_LIMIT_S", 0.8)
            monkeypatch.setattr(library, "count_pages", never_ends_with)
            tried = await asyncio.gather(*(api.get(f"/books/{book.id}/pdf/{what}") for what in ("info", "page/1")))
            _no_pdf_is_opened(monkeypatch)
            later = await asyncio.gather(*(api.get(f"/books/{book.id}/pdf/{what}") for what in ("info", "page/1")))
            assert [(a.status_code, a.json()) for a in (*tried, *later)] == [TOO_HEAVY] * 4
            assert (pathlib.Path(book.pdf_path).with_suffix(".tries")).read_text() == "one\n"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_marker_that_cannot_be_written_changes_nothing_for_the_person(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app
        from app.settings import get_settings

        async with await owner_client(app) as api:
            book = await _heavy_book(monkeypatch)
            get_settings().cache_dir.write_text("a file is in its place")
            answer = await api.get(f"/books/{book.id}/pdf/page/1")
            assert (answer.status_code, answer.json()) == TOO_HEAVY

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("what", ["torn", "locked", "no pages"])
def test_a_page_of_a_pdf_that_cannot_be_opened_says_so(monkeypatch, tmp_path, caplog, what):
    """Whether its pages were counted once or not. It is quick to find out, so nothing is marked."""

    async def scenario():
        from app.main import app

        with fitz.open(stream=_pdf()) as doc:
            locked = doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="a", owner_pw="b")
        async with await owner_client(app) as api:
            book = await _book()
            path = pathlib.Path(book.pdf_path)
            path.write_bytes({"torn": b"%PDF-1.7 torn", "locked": locked, "no pages": b""}[what])
            for page_count in (1, 0):
                await book.set({"page_count": page_count})
                answer = await api.get(f"/books/{book.id}/pdf/page/1")
                assert (answer.status_code, answer.json()) == NOT_SHOWN
            answer = await api.get(f"/books/{book.id}/pdf/info")  # it would have to count them
            assert (answer.status_code, answer.json()) == NOT_SHOWN
            assert not _cache_of(book).exists()
        said = [r.getMessage() for r in caplog.records if r.name.startswith("app.")]
        assert any("could not be shown" in line for line in said)
        for private in (path.stem, book.title, str(tmp_path)):
            assert private not in caplog.text, private

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("which", ["book", "sample"])
@pytest.mark.parametrize("trouble", ["Permission denied", "Input/output error"])
def test_a_file_the_server_cannot_read_is_a_fault_of_the_server(monkeypatch, tmp_path, caplog, which, trouble):
    """The log says what failed, and not which file."""

    async def scenario():
        from app import samples
        from app.api import library
        from app.api import samples as sample_routes
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            path = pathlib.Path(book.pdf_path)
            if which == "sample":  # not for a book: the hashes of the samples are looked up once and kept
                info = samples.SampleInfo("small", "Small", "hash", path.name, "hash", path.parent)
                monkeypatch.setattr(samples, "sample_info", lambda _id: info)
            if trouble == "Permission denied":
                path.chmod(0)
            else:
                new_line(monkeypatch)  # its child has a broken disk from now on
                monkeypatch.setattr(library, "draw_page", draw_from_a_broken_disk)
                monkeypatch.setattr(sample_routes, "draw_page", draw_from_a_broken_disk)
            answer = await api.get(f"/books/{book.id}/pdf/page/1" if which == "book" else "/samples/small/pdf/page/1")
            assert (answer.status_code, answer.text) == (500, "Internal Server Error")
        said = [r for r in caplog.records if r.name.startswith("app.") and r.levelno == logging.ERROR]
        assert len(said) == 1 and trouble in said[0].getMessage()
        for private in (path.stem, book.title, str(tmp_path)):
            assert private not in caplog.text, private

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("what", ["info", "page/1"])
def test_a_folder_the_server_cannot_read_is_a_fault_of_the_server(monkeypatch, tmp_path, caplog, what):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            folder = pathlib.Path(book.pdf_path).parent
            mode = folder.stat().st_mode
            folder.chmod(0)
            try:
                answer = await api.get(f"/books/{book.id}/pdf/{what}")
            finally:
                folder.chmod(mode)
            assert (answer.status_code, answer.text) == (500, "Internal Server Error")
            assert (await api.get(f"/books/{book.id}/pdf/{what}")).status_code == 200
        [said] = [r for r in caplog.records if r.name.startswith("app.") and r.levelno == logging.ERROR]
        assert "Permission denied" in said.getMessage()
        for private in (pathlib.Path(book.pdf_path).stem, book.title, str(tmp_path)):
            assert private not in caplog.text, private

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_does_not_pay_for_the_memory_of_the_pages_before_it(monkeypatch, tmp_path):
    """The first page leaves no room for the second one, which is drawn all the same. The third finds no room anywhere:
    that is its own fault, found out in two tries, and never tried again."""

    async def scenario():
        from app.api import library
        from app.main import app

        new_line(monkeypatch)
        async with await owner_client(app) as api:
            book = await _book()
            await book.set({"page_count": 9})
            await _give(book, _pages(9))
            tries = pathlib.Path(book.pdf_path).with_suffix(".tries")
            monkeypatch.setattr(library, "draw_page", draw_and_keep)
            for page in (1, 2):
                answer = await api.get(f"/books/{book.id}/pdf/page/{page}")
                assert answer.status_code == 200 and answer.content.startswith(b"\x89PNG"), page
            assert not list(_cache_of(book).glob("*.heavy"))
            assert len(tries.read_text().split()) == 2
            for _ in range(2):
                answer = await api.get(f"/books/{book.id}/pdf/page/3")
                assert (answer.status_code, answer.json()) == TOO_HEAVY
            assert [p.name for p in _cache_of(book).glob("*.heavy")] == ["page-3-2.0.heavy"]
            assert len(tries.read_text().split()) == 4

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_whose_process_was_ended_by_the_system_is_tried_again(monkeypatch, tmp_path):
    """The kernel ends the largest process when the memory of the server is short. Only our own limits make a marker."""

    async def scenario():
        from app.api import library
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            url = f"/books/{book.id}/pdf/page/1"
            with monkeypatch.context() as patch:
                patch.setattr(library, "draw_page", ended_by_the_system)
                answer = await api.get(url)
                assert (answer.status_code, answer.json()) == TOO_HEAVY
            assert not list(_cache_of(book).glob("*.heavy"))
            assert (await api.get(url)).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_process_that_does_not_start_is_not_the_fault_of_the_page(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app
        from app.pdf_process import PdfProcessDown

        async with await owner_client(app) as api:
            url = await _page_url()
            new_line(monkeypatch)
            monkeypatch.setattr(sys, "executable", "/nowhere/python")
            with pytest.raises(PdfProcessDown):  # a 500: the test client hands the error on
                await api.get(url)

    _run(monkeypatch, tmp_path, scenario)


# --- the disk ---


@needs_mongo
@pytest.mark.parametrize("which", ["book", "sample"])
def test_a_picture_is_shown_and_not_kept_when_the_disk_is_nearly_full(monkeypatch, tmp_path, which):
    def scenario_with(room):
        async def scenario():
            from app.main import app
            from app.settings import get_settings

            async with await owner_client(app) as api:
                url = await _page_url() if which == "book" else SAMPLE_PAGE
                for _ in range(2):
                    answer = await api.get(url)
                    assert answer.status_code == 200 and answer.content.startswith(b"\x89PNG")
            assert len(list(get_settings().cache_dir.rglob("*.*"))) == (1 if room else 0)

        return scenario

    monkeypatch.setenv("MIN_FREE_DISK_GB", "0")
    _run(monkeypatch, tmp_path, scenario_with(True))
    shutil.rmtree(tmp_path / "storage")
    monkeypatch.setenv("MIN_FREE_DISK_GB", "1000000")
    _run(monkeypatch, tmp_path, scenario_with(False))


@needs_mongo
@pytest.mark.parametrize("which, floor, kept", [("book", 0.6, 0), ("book", 0.4, 1), ("sample", 0.6, 1)])
def test_pictures_stop_being_kept_long_before_uploads_are_refused(monkeypatch, tmp_path, which, floor, kept):
    """Else the pictures of one account could take the last room, and nobody could add a book. Those of the sample are
    few, and the landing page shows them: they are kept as long as a book can be added. ``floor`` is a part of the disk."""

    async def scenario():
        from app.main import app
        from app.settings import get_settings

        async with await owner_client(app) as api:
            url = await _page_url() if which == "book" else SAMPLE_PAGE
            answer = await api.get(url)
            assert answer.status_code == 200 and answer.content.startswith(b"\x89PNG")
            assert len(list(get_settings().cache_dir.rglob("*.png"))) == kept
            uploaded = await api.post("/upload", files={"file": ("book.pdf", untitled_pdf(), "application/pdf")})
            assert uploaded.status_code == 200, uploaded.text

    monkeypatch.setenv("MIN_FREE_DISK_GB", str(floor * shutil.disk_usage(tmp_path).free / 1024**3))
    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_pictures_of_a_sample_are_kept_and_belong_to_its_pdf(monkeypatch, tmp_path):
    """The landing page shows one: it does not wait in the line behind somebody's heavy PDF."""

    async def scenario():
        import dataclasses

        from app import samples
        from app.main import app
        from app.settings import get_settings

        async with api_client(app) as guest:
            first = await guest.get(SAMPLE_PAGE)
            [kept] = get_settings().cache_dir.rglob("*.*")
            info = samples.sample_info("andersen")
            assert kept.name == "page-1-2.0.png" and kept.read_bytes() == first.content
            assert "andersen" in kept.parent.name and info.pdf_hash[:16] in kept.parent.name
            with monkeypatch.context() as patch:
                _no_pdf_is_opened(patch)
                again = await guest.get(SAMPLE_PAGE)
                assert (again.status_code, again.content) == (200, first.content)
                assert again.headers["cache-control"] == first.headers["cache-control"] == "public, max-age=3600"
                for number in ("0", "-1", "3001", "9" * 400):  # no path is built from these
                    answer = await guest.get(SAMPLE_PAGE.replace("page/1", f"page/{number}"))
                    assert (answer.status_code, answer.json()) == (404, {"detail": "No such sample page"}), number[:10]
            (tmp_path / "new.pdf").write_bytes(untitled_pdf())
            changed = dataclasses.replace(info, pdf_hash="0" * 64, directory=tmp_path, pdf="new.pdf")
            monkeypatch.setattr(samples, "sample_info", lambda _id: changed)
            assert (await guest.get(SAMPLE_PAGE)).content != first.content

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_that_goes_while_its_heavy_page_is_tried_leaves_no_marker(monkeypatch, tmp_path):
    """However long the removal takes: the request goes on after it."""

    async def scenario():
        from app import deletion
        from app.api import library
        from app.main import app

        begun, removed = asyncio.Event(), asyncio.Event()

        async def goes_on_after_the_removal(*args, limit_s):
            begun.set()
            try:
                return await in_pdf_process(*args, limit_s=limit_s)
            finally:
                await removed.wait()

        async with await owner_client(app) as api:
            book = await _heavy_book(monkeypatch)
            monkeypatch.setattr(library, "in_pdf_process", goes_on_after_the_removal)
            trying = asyncio.create_task(api.get(f"/books/{book.id}/pdf/page/1"))
            async with asyncio.timeout(10):
                await begun.wait()
            await deletion.keep_book(book)
            removed.set()
            answer = await trying
        assert (answer.status_code, answer.json()) == (404, {"detail": "Book not found"})
        assert not _cache_of(book).exists()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_too_many_pages_at_once_are_refused_for_now(monkeypatch, tmp_path):
    async def scenario():
        from app import pdf_process
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            monkeypatch.setattr(pdf_process, "MAX_WAITING", 0)
            for url in (f"/books/{book.id}/pdf/page/1", SAMPLE_PAGE):
                answer = await api.get(url)
                assert (answer.status_code, answer.json()) == (
                    503,
                    {"detail": "Too many pages are being drawn right now. Try again in a moment."},
                )
            assert not _cache_of(book).exists()  # not marked: it is not the page's fault

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("told", [False, True], ids=["at its end", "when it is told to"])
def test_the_child_ends_when_the_api_stops(monkeypatch, tmp_path, told):
    """The web server's own handler of the signal still runs, after the child was ended."""

    async def scenario():
        from app import main

        monkeypatch.setattr(main, "close_db", lambda: None)  # the test still needs it, to drop the database
        new_line(monkeypatch)  # it ends stopped
        heard = []
        before = signal.signal(signal.SIGTERM, lambda *_: heard.append("the web server"))
        try:
            async with main.app.router.lifespan_context(main.app):
                child = await in_pdf_process(os.getpid, limit_s=5)
                if told:
                    page = asyncio.create_task(in_pdf_process(never_ends, tmp_path / "started", limit_s=60))
                    await there(tmp_path / "started")
                    signal.raise_signal(signal.SIGTERM)
                    with pytest.raises(PdfBusy):
                        await page
                    assert gone(child)
        finally:
            signal.signal(signal.SIGTERM, before)
        assert gone(child) and heard == ["the web server"] * told

    _run(monkeypatch, tmp_path, scenario)


# --- the drawing itself: ordinary functions, called here ---


def _one_page(tmp_path) -> pathlib.Path:
    path = tmp_path / "book.pdf"
    path.write_bytes(_pdf())
    return path


def test_a_page_has_eight_seconds():
    from app.pdf_process import PAGE_LIMIT_S

    assert PAGE_LIMIT_S == 8


def test_a_page_is_drawn_at_twice_its_size_and_a_page_that_is_not_there_is_none(tmp_path):
    from app.pdf_pages import count_pages, render_pdf_page

    path = _page_of(tmp_path, 595.28, 841.89)  # A4
    with fitz.open(path) as doc:
        twice = doc[0].get_pixmap(matrix=fitz.Matrix(2, 2))
    drawn = fitz.Pixmap(render_pdf_page(path, 1))
    assert (drawn.width, drawn.height) == (twice.width, twice.height) == (1191, 1684) and drawn.samples == twice.samples
    assert count_pages(path) == 1 and count_pages(tmp_path / "gone.pdf") is None
    assert render_pdf_page(path, 0) is None and render_pdf_page(path, 2) is None
    assert render_pdf_page(tmp_path / "gone.pdf", 1) is None


def _page_of(tmp_path, width, height) -> pathlib.Path:
    path = tmp_path / "book.pdf"
    with fitz.open() as doc:
        doc.new_page(width=width, height=height).draw_circle((width / 2, height / 2), min(width, height) / 3)
        doc.save(path)
    return path


def _pages(number: int) -> bytes:
    with fitz.open() as doc:
        for page in range(1, number + 1):
            doc.new_page().insert_text((72, 72), f"page {page}")
        return doc.tobytes()


@needs_mongo
def test_a_large_page_of_a_book_and_of_a_sample_come_back_smaller(monkeypatch, tmp_path):
    async def scenario():
        from app import samples
        from app.main import app

        large = _page_of(tmp_path, 5_000, 4_000)
        async with await owner_client(app) as api:
            book = await _book()
            await _give(book, large.read_bytes())
            answers = [await api.get(f"/books/{book.id}/pdf/page/1")]
            # Only now: the hashes of the samples are looked up once, for a book, and kept.
            info = samples.SampleInfo("large", "Large", "hash", large.name, "hash", tmp_path)
            monkeypatch.setattr(samples, "sample_info", lambda _id: info)
            answers.append(await api.get("/samples/large/pdf/page/1"))
        for answer in answers:
            drawn = fitz.Pixmap(answer.content)
            assert 7_950_000 < drawn.width * drawn.height <= 8_000_000
            assert drawn.width / drawn.height == pytest.approx(5 / 4, abs=0.001)
        assert [p.name for p in _cache_of(book).iterdir()] == ["page-1-2.0.png"]

    _run(monkeypatch, tmp_path, scenario)


def test_a_long_and_thin_page_is_drawn_smaller(tmp_path):
    from app.pdf_pages import PageNotShown, render_pdf_page

    for size, drawn_as in (((14_400, 3), (20_000, 5)), ((3, 14_400), (5, 20_000)), ((9_000, 3), (18_000, 6))):
        drawn = fitz.Pixmap(render_pdf_page(_page_of(tmp_path, *size), 1))
        assert (drawn.width, drawn.height) == drawn_as
    with pytest.raises(PageNotShown):
        render_pdf_page(_page_of(tmp_path, 30_000, 1), 1)  # not even one pixel high


def test_the_scale_is_the_largest_that_fits_and_a_size_that_is_nonsense_is_refused():
    """PyMuPDF puts a normal size in place of a nonsense one today; nothing here relies on it."""
    from app.pdf_pages import MAX_PIXELS, PageNotShown, fitting_scale

    assert MAX_PIXELS == 8_000_000
    for width, height in [(3_000, 2_000), (2_383.94, 3_370.39), (4_321.7, 1_234.5), (14_400, 700.3)]:
        scale = fitting_scale(width, height)
        side = (fitz.Rect(0, 0, width, height) * fitz.Matrix(scale, scale)).irect
        assert scale < 2 and 0.99 * MAX_PIXELS < side.width * side.height <= MAX_PIXELS, (width, height)
    for size in (0, -5, float("nan"), float("inf")):
        for page in ((size, 800), (600, size)):
            with pytest.raises(PageNotShown):
                fitting_scale(*page)


def test_an_image_appears_in_the_cache_only_whole(monkeypatch, tmp_path):
    """Another request reads the cache while this one writes it, and a browser keeps what it got for a week."""
    from app.pdf_pages import draw_page

    cache = tmp_path / "cache" / "page-1-2.0.png"
    real, seen = pathlib.Path.write_bytes, []

    def watched(path, data):
        written = real(path, data)
        seen.append(cache.exists())
        return written

    path = _one_page(tmp_path)
    monkeypatch.setattr(pathlib.Path, "write_bytes", watched)
    png = draw_page(path, cache, 1, 0)
    assert seen == [False]  # written under another name, then moved into place
    assert [p.name for p in cache.parent.iterdir()] == [cache.name] and cache.read_bytes() == png


@pytest.mark.parametrize("trouble", [errno.ENOENT, errno.ENOSPC], ids=["it is gone", "the disk is full"])
@pytest.mark.parametrize("at", ["the folder", "the bytes", "the move"])
def test_a_picture_that_cannot_be_stored_is_shown_all_the_same(monkeypatch, tmp_path, trouble, at):
    from app.pdf_pages import draw_page

    cache = tmp_path / "cache" / "page-1-2.0.png"
    real = pathlib.Path.write_bytes

    def fails(*_args, **_kwargs):
        raise OSError(trouble, os.strerror(trouble))

    def half_of_it(path, data):
        real(path, data[: len(data) // 2])
        fails()

    path = _one_page(tmp_path)
    if at == "the folder":
        monkeypatch.setattr(pathlib.Path, "mkdir", fails)
    elif at == "the bytes":
        monkeypatch.setattr(pathlib.Path, "write_bytes", half_of_it)
    else:
        monkeypatch.setattr(os, "replace", fails)
    assert draw_page(path, cache, 1, 0).startswith(b"\x89PNG")
    assert not [p for p in tmp_path.rglob("*") if p.is_file() and p != path]


def test_a_cache_folder_removed_as_the_image_is_written_is_no_error(monkeypatch, tmp_path):
    from app.pdf_pages import draw_page

    cache = tmp_path / "cache" / "page-1-2.0.png"
    real = pathlib.Path.write_bytes

    def folder_goes_first(path, data):
        shutil.rmtree(cache.parent)
        return real(path, data)

    path = _one_page(tmp_path)
    monkeypatch.setattr(pathlib.Path, "write_bytes", folder_goes_first)
    assert draw_page(path, cache, 1, 0).startswith(b"\x89PNG")
    assert not cache.parent.exists()


def test_the_pictures_of_one_book_have_a_limit_together(monkeypatch, tmp_path):
    from app import pdf_pages

    assert pdf_pages.MAX_CACHE_MB == 300
    monkeypatch.setattr(pdf_pages, "MAX_CACHE_MB", 1)
    path, folder = _one_page(tmp_path), tmp_path / "cache"
    size = len(pdf_pages.render_pdf_page(path, 1))
    folder.mkdir()
    (folder / "page-2-2.0.png").write_bytes(bytes(1024 * 1024 - size))
    assert len(pdf_pages.draw_page(path, folder / "page-1-2.0.png", 1, 0)) == size  # it just fits
    (folder / "page-1-2.0.png").unlink()
    (folder / "page-3-2.0.png").write_bytes(b"1")
    assert len(pdf_pages.draw_page(path, folder / "page-1-2.0.png", 1, 0)) == size
    assert sorted(p.name for p in folder.iterdir()) == ["page-2-2.0.png", "page-3-2.0.png"]


def test_the_disk_keeps_its_free_room(monkeypatch, tmp_path):
    from app import pdf_pages

    path, cache = _one_page(tmp_path), tmp_path / "cache" / "page-1-2.0.png"
    size = len(pdf_pages.render_pdf_page(path, 1))
    usage = shutil.disk_usage(tmp_path)
    for free, kept in ((9_999 + size, False), (10_000 + size, True)):
        monkeypatch.setattr(shutil, "disk_usage", lambda _path, free=free: usage._replace(free=free))
        assert len(pdf_pages.draw_page(path, cache, 1, 10_000)) == size
        assert cache.exists() is kept
