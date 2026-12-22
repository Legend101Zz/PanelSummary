"""Page images: answered as plain bytes without ``Range`` support, and drawn in the PDF process.

``FileResponse`` of this Starlette version takes a long time over a long ``Range`` header, from anyone who may
see the page. The process itself is tested in test_pdf_process.py.
The database tests need a MongoDB at $TEST_MONGODB_URL and are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import os
import pathlib
import shutil
import signal
import threading

import fitz
import pytest

from app.pdf_process import PdfBusy, in_pdf_process
from helpers import heavy_pdf, make_user, owner_client, run_scenario
from test_ownership import _insert_book, _pdf
from test_pdf_process import gone, hold_each_draw, never_ends, there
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


# --- the PDF process draws, beside the API ---

SAMPLE_PAGE = "/samples/andersen/pdf/page/1"
TOO_HEAVY = (422, {"detail": "This page is too heavy to show."})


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
    from app.api import library

    async def refuse(*_args, **_kwargs):
        pytest.fail("the PDF was opened")

    monkeypatch.setattr(library, "in_pdf_process", refuse)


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
    from app.api import library

    monkeypatch.setattr(library, "PAGE_LIMIT_S", 0.5)
    book = await _book()
    pathlib.Path(book.pdf_path).write_bytes(heavy_pdf())
    return book


@needs_mongo
def test_a_page_that_is_too_heavy_is_tried_once(monkeypatch, tmp_path):
    """The first request waits for the time limit. A request in the line behind it, and any later one, is answered
    from the marker in the book's cache folder. Another scale is another try."""

    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            book = await _heavy_book(monkeypatch)
            url = f"/books/{book.id}/pdf/page/1"
            both = [asyncio.create_task(api.get(url)) for _ in range(2)]
            assert (await api.get("/health")).status_code == 200
            assert not any(one.done() for one in both)  # while the page is being tried
            for answer in await asyncio.gather(*both):
                assert (answer.status_code, answer.json()) == TOO_HEAVY
            assert [(p.name, p.stat().st_size) for p in _cache_of(book).iterdir()] == [("page-1-2.0.heavy", 0)]
            assert (await api.get(f"{url}?scale=1.0")).status_code == 422
            assert (_cache_of(book) / "page-1-1.0.heavy").is_file()
            _no_pdf_is_opened(monkeypatch)
            again = await api.get(url)
            assert (again.status_code, again.json()) == TOO_HEAVY

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_that_goes_while_its_heavy_page_is_tried_leaves_no_marker(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion
        from app.main import app

        async with await owner_client(app) as api:
            book = await _heavy_book(monkeypatch)
            trying = asyncio.create_task(api.get(f"/books/{book.id}/pdf/page/1"))
            await asyncio.sleep(0.2)
            await deletion.keep_book(book)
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


def test_a_page_is_drawn_at_its_scale_and_a_page_that_is_not_there_is_none(tmp_path):
    from app.pdf_pages import count_pages, render_pdf_page

    path = _one_page(tmp_path)
    assert count_pages(path) == 1 and count_pages(tmp_path / "gone.pdf") is None
    size = {scale: fitz.Pixmap(render_pdf_page(path, 1, scale)).width for scale in (1.0, 2.0)}
    assert size[2.0] == 2 * size[1.0] and fitz.Pixmap(render_pdf_page(path, 1)).width == size[2.0]
    assert render_pdf_page(path, 0) is None and render_pdf_page(path, 2) is None
    assert render_pdf_page(tmp_path / "gone.pdf", 1) is None


def _page_of(tmp_path, width, height) -> pathlib.Path:
    path = tmp_path / "book.pdf"
    with fitz.open() as doc:
        doc.new_page(width=width, height=height).draw_circle((width / 2, height / 2), min(width, height) / 3)
        doc.save(path)
    return path


def test_an_a4_page_at_the_largest_scale_is_drawn_as_asked(tmp_path):
    from app.pdf_pages import render_pdf_page

    path = _page_of(tmp_path, 595.28, 841.89)
    with fitz.open(path) as doc:
        asked = doc[0].get_pixmap(matrix=fitz.Matrix(3, 3))
    drawn = fitz.Pixmap(render_pdf_page(path, 1, 3.0))
    assert (drawn.width, drawn.height) == (asked.width, asked.height) == (1786, 2526) and drawn.samples == asked.samples


def test_a_very_large_page_is_drawn_smaller_with_its_shape_kept(tmp_path):
    from app.pdf_pages import render_pdf_page

    drawn = fitz.Pixmap(render_pdf_page(_page_of(tmp_path, 14_400, 14_400), 1, 3.0))
    assert 15_900_000 < drawn.width * drawn.height <= 16_000_000 and drawn.width == drawn.height


@needs_mongo
def test_a_large_page_of_a_book_and_of_a_sample_come_back_smaller(monkeypatch, tmp_path):
    """The cached picture keeps the name of the scale that was asked, so that the next request finds it."""

    async def scenario():
        from app import samples
        from app.main import app

        large = _page_of(tmp_path, 5_000, 4_000)
        async with await owner_client(app) as api:
            book = await _book()
            shutil.copy(large, book.pdf_path)
            info = samples.SampleInfo("large", "Large", "hash", large.name, "hash", tmp_path)
            monkeypatch.setattr(samples, "sample_info", lambda _id: info)
            answers = [await api.get(url) for url in (f"/books/{book.id}/pdf/page/1?scale=2.0", "/samples/large/pdf/page/1")]
        for answer in answers:
            drawn = fitz.Pixmap(answer.content)
            assert 15_900_000 < drawn.width * drawn.height <= 16_000_000
            assert drawn.width / drawn.height == pytest.approx(5 / 4, abs=0.001)
        assert [p.name for p in _cache_of(book).iterdir()] == ["page-1-2.0.png"]

    _run(monkeypatch, tmp_path, scenario)


def test_a_strip_is_drawn_only_while_its_sides_make_sense(tmp_path):
    from app.pdf_pages import render_pdf_page
    from app.pdf_process import PdfTooHeavy

    strip = _page_of(tmp_path, 14_400, 3)
    drawn = fitz.Pixmap(render_pdf_page(strip, 1, 1.0))
    assert (drawn.width, drawn.height) == (14_400, 3)
    with pytest.raises(PdfTooHeavy):  # 28,800 pixels wide
        render_pdf_page(strip, 1, 2.0)
    with pytest.raises(PdfTooHeavy):  # half a pixel high
        render_pdf_page(_page_of(tmp_path, 100, 1), 1, 0.5)


def test_the_scale_is_the_largest_that_fits_and_a_size_that_is_nonsense_is_refused():
    """PyMuPDF puts a normal size in place of a nonsense one today; nothing here relies on it."""
    from app.pdf_pages import MAX_PIXELS, fitting_scale
    from app.pdf_process import PdfTooHeavy

    for width, height in [(3_000, 2_000), (2_383.94, 3_370.39), (4_321.7, 1_234.5), (14_400, 700.3)]:
        scale = fitting_scale(width, height, 3.0)
        side = (fitz.Rect(0, 0, width, height) * fitz.Matrix(scale, scale)).irect
        assert scale < 3.0 and 0.99 * MAX_PIXELS < side.width * side.height <= MAX_PIXELS, (width, height)
    for size in (0, -5, float("nan"), float("inf")):
        for page in ((size, 800), (600, size)):
            with pytest.raises(PdfTooHeavy):
                fitting_scale(*page, 2.0)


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
    png = draw_page(path, cache, 1, 2.0)
    assert seen == [False]  # written under another name, then moved into place
    assert [p.name for p in cache.parent.iterdir()] == [cache.name] and cache.read_bytes() == png


def test_a_cache_folder_removed_as_the_image_is_written_is_no_error(monkeypatch, tmp_path):
    from app.pdf_pages import draw_page

    cache = tmp_path / "cache" / "page-1-2.0.png"
    real = pathlib.Path.write_bytes

    def folder_goes_first(path, data):
        shutil.rmtree(cache.parent)
        return real(path, data)

    path = _one_page(tmp_path)
    monkeypatch.setattr(pathlib.Path, "write_bytes", folder_goes_first)
    assert draw_page(path, cache, 1, 2.0).startswith(b"\x89PNG")
