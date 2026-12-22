"""Page images: answered as plain bytes without ``Range`` support, and drawn by one thread beside the API.

``FileResponse`` of this Starlette version takes a long time over a long ``Range`` header, from anyone who may
see the page. PyMuPDF on the event loop stops every other request, and it must not run in two threads at once.
The database tests need a MongoDB at $TEST_MONGODB_URL and are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import pathlib
import shutil
import threading
import time

import fitz
import pytest

from helpers import make_user, owner_client, run_scenario
from test_ownership import _insert_book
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
            assert answer.headers["cache-control"] == "private, max-age=604800"
            assert "Cookie" in answer.headers["vary"]
            assert "content-range" not in answer.headers and "accept-ranges" not in answer.headers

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


# --- one thread draws, beside the API ---

SAMPLE_PAGE = "/samples/andersen/pdf/page/1"


class _Gate:
    """Holds every draw until `open` is set, and records who drew."""

    def __init__(self, monkeypatch):
        self.started, self.open = threading.Event(), threading.Event()
        self.draws, self.held_too_long = [], False
        real = fitz.Page.get_pixmap

        def held(page, *args, **kwargs):
            self.draws.append(threading.current_thread())
            self.started.set()
            if not self.open.wait(1.0):  # nobody can open it while the event loop waits here
                self.held_too_long = True
            return real(page, *args, **kwargs)

        monkeypatch.setattr(fitz.Page, "get_pixmap", held)

    async def wait_for_a_draw(self):
        while not self.started.is_set():
            await asyncio.sleep(0.005)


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
            gate = _Gate(monkeypatch)
            drawing = asyncio.create_task(api.get(url))
            await gate.wait_for_a_draw()
            assert (await api.get("/health")).status_code == 200
            assert not drawing.done()
            gate.open.set()
            assert (await drawing).content.startswith(b"\x89PNG")
        assert not gate.held_too_long

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_pymupdf_is_used_by_one_thread_one_call_at_a_time(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            url = await _page_url()
            running, most, threads = [], [], set()

            def watched(real):
                def call(*args, **kwargs):
                    running.append(1)
                    most.append(len(running))
                    threads.add(threading.current_thread())
                    time.sleep(0.01)
                    try:
                        return real(*args, **kwargs)
                    finally:
                        running.pop()

                return call

            monkeypatch.setattr(fitz.Page, "get_pixmap", watched(fitz.Page.get_pixmap))
            monkeypatch.setattr(fitz, "open", watched(fitz.open))
            asked = [url, f"{url}?scale=1.0", url.replace("page/1", "info"), SAMPLE_PAGE]
            answers = await asyncio.gather(*(api.get(one) for one in asked))
        assert [a.status_code for a in answers] == [200] * 4
        assert answers[2].json()["total_pages"] == 1
        assert max(most) == 1 and len(threads) == 1 and threading.main_thread() not in threads

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_picture_drawn_while_a_request_waited_is_not_drawn_again(monkeypatch, tmp_path):
    async def scenario():
        from app.api import library
        from app.main import app

        async with await owner_client(app) as api:
            url = await _page_url()
            gate = _Gate(monkeypatch)
            queued, real = [], library.in_pdf_thread

            async def counted(function, *args):
                queued.append(function)
                return await real(function, *args)

            monkeypatch.setattr(library, "in_pdf_thread", counted)
            both = [asyncio.create_task(api.get(url)) for _ in range(2)]
            while len(queued) < 2:
                await asyncio.sleep(0.005)
            gate.open.set()
            first, second = await asyncio.gather(*both)
        assert first.content == second.content and first.content.startswith(b"\x89PNG")
        assert len(gate.draws) == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_number_the_book_does_not_have_is_404_before_the_pdf_is_opened(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            url = await _page_url()
            monkeypatch.setattr(fitz, "open", lambda *a, **k: pytest.fail("the PDF was opened"))
            for number in ("2", "9" * 400):
                answer = await api.get(url.replace("page/1", f"page/{number}"))
                assert (answer.status_code, answer.json()) == (404, {"detail": "Page out of range"}), number[:10]
            assert (await api.get(url.replace("page/1", "page/" + "9" * 5000))).status_code == 422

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
            gate = _Gate(monkeypatch)
            drawing = asyncio.create_task(api.get(f"/books/{book.id}/pdf/page/1"))
            await gate.wait_for_a_draw()
            await getattr(deletion, how)(book)
            gate.open.set()
            answer = await drawing
        assert (answer.status_code, answer.json()) == (404, {"detail": "Book not found"})
        assert not _cache_of(book).exists() and not gate.held_too_long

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
        from app.api import library
        from app.main import app

        async with await owner_client(app) as api:
            first, second = await _book(), await _book(title="Another")
            gate = _Gate(monkeypatch)
            queued, real = [], library.in_pdf_thread

            async def counted(function, *args):
                queued.append(function)
                return await real(function, *args)

            monkeypatch.setattr(library, "in_pdf_thread", counted)
            ahead = asyncio.create_task(api.get(f"/books/{first.id}/pdf/page/1"))
            await gate.wait_for_a_draw()
            behind = asyncio.create_task(api.get(f"/books/{second.id}/pdf/page/1"))
            while len(queued) < 2:
                await asyncio.sleep(0.005)
            pathlib.Path(second.pdf_path).unlink()
            gate.open.set()
            assert (await ahead).status_code == 200
            assert (await behind).status_code == 404

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_image_appears_in_the_cache_only_whole(monkeypatch, tmp_path):
    """Another request reads the cache while this one writes it, and a browser keeps what it got for a week."""

    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            real, seen = pathlib.Path.write_bytes, []

            def watched(path, data):
                written = real(path, data)
                if path.parent == _cache_of(book):
                    seen.append(sorted(p.name for p in path.parent.glob("*.png")))
                return written

            monkeypatch.setattr(pathlib.Path, "write_bytes", watched)
            assert (await api.get(f"/books/{book.id}/pdf/page/1")).status_code == 200
        assert seen == [[]]  # written under another name, then moved into place
        assert [p.name for p in _cache_of(book).iterdir()] == ["page-1-2.0.png"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_cache_folder_removed_as_the_image_is_written_is_no_500(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            book = await _book()
            real = pathlib.Path.write_bytes

            def folder_goes_first(path, data):
                if path.parent == _cache_of(book):
                    shutil.rmtree(path.parent)
                return real(path, data)

            monkeypatch.setattr(pathlib.Path, "write_bytes", folder_goes_first)
            answer = await api.get(f"/books/{book.id}/pdf/page/1")
        assert answer.status_code == 200 and answer.content.startswith(b"\x89PNG")

    _run(monkeypatch, tmp_path, scenario)
