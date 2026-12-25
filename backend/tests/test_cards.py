"""The picture that a chat app shows beside a shared link (app/cards.py, app/card_child.py): who gets it, what is on it, and what
a page or a title made to do harm can do.

The page and the texts come from members, so the picture is drawn in a process of its own (``pdf_process.in_card_process``), with
a line of its own. What that process is, and how it ends, is in test_pdf_process.py: it is the same for both kinds of work.

The routes need a MongoDB at $TEST_MONGODB_URL (throwaway database); those tests are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import base64
import functools
import gzip
import hashlib
import itertools
import json
import logging
import os
import re
import signal
import socket
import time
from pathlib import Path
from urllib.parse import quote

import pytest
from bson import ObjectId

from app import pdf_process
from app.card_child import FONTS, SPINES, NotDrawable, _card, draw, parts_of
from app.cards import spine_colour
from app.pdf_process import CARDS, PdfBusy, PdfProcessDied, PdfProcessKilled, PdfTooHeavy, in_card_process, in_pdf_process
from helpers import make_user, run_scenario
from test_feed import NOW, _edition, _maker, _manga
from test_hiding import _hide
from test_kept_books import _processed_book
from test_links import _link, _switch, _turn_off
from test_pdf_process import LINUX, ended_by_the_system, gone, keep, never_ends, new_line, there, wait_for
from test_preflight import needs_mongo
from test_reports import _whole
from test_saves import _as


@pytest.fixture(autouse=True)
def _lines_of_their_own(monkeypatch):
    """Each test begins as a new process does, and leaves no child behind."""
    new_line(monkeypatch)
    yield
    pdf_process.stop()


# --- the process: a second kind of work ---


async def card_child_pid() -> int:
    return await in_card_process(os.getpid, limit_s=5)


@pytest.mark.parametrize("held, free", [(in_pdf_process, in_card_process), (in_card_process, in_pdf_process)], ids=["a PDF", "a card"])
def test_neither_waits_for_the_other(tmp_path, held, free):
    async def scenario():
        ahead = asyncio.create_task(held(wait_for, tmp_path / "started", tmp_path / "go", limit_s=20))
        await there(tmp_path / "started")
        behind = asyncio.create_task(held(os.getpid, limit_s=20))
        async with asyncio.timeout(5):
            other = await free(os.getpid, limit_s=5)
        assert not ahead.done() and not behind.done()
        (tmp_path / "go").touch()
        assert await ahead == await behind != other

    asyncio.run(scenario())


def test_the_line_of_the_cards_is_short_and_that_of_the_pdfs_as_long_as_it_was(tmp_path):
    async def scenario():
        ahead = asyncio.create_task(in_card_process(wait_for, tmp_path / "started", tmp_path / "go", limit_s=20))
        await there(tmp_path / "started")
        waiting = [asyncio.create_task(card_child_pid()) for _ in range(10)]
        await asyncio.sleep(0)
        with pytest.raises(PdfBusy):
            await card_child_pid()
        pdfs = [asyncio.create_task(in_pdf_process(os.getpid, limit_s=5)) for _ in range(11)]
        assert len(set(await asyncio.gather(*pdfs))) == 1
        (tmp_path / "go").touch()
        assert {await ahead, *await asyncio.gather(*waiting)} == {await card_child_pid()}

    asyncio.run(scenario())


@pytest.mark.parametrize("how", ["stop", "the signal that stops the service"])
def test_a_stop_ends_both_children(tmp_path, how):
    async def scenario():
        with pdf_process.stopped_with_the_service():
            pids = [await in_pdf_process(os.getpid, limit_s=5), await card_child_pid()]
            work = [in_pdf_process(never_ends, tmp_path / "a", limit_s=60), in_card_process(never_ends, tmp_path / "b", limit_s=60)]
            calls = [asyncio.create_task(one) for one in work]
            await there(tmp_path / "a"), await there(tmp_path / "b")
            if how == "stop":
                pdf_process.stop()
            else:
                os.kill(os.getpid(), signal.SIGTERM)
            answers = await asyncio.gather(*calls, return_exceptions=True)
            assert [type(answer) for answer in answers] == [PdfBusy] * 2 and all(gone(pid) for pid in pids)
            with pytest.raises(PdfBusy):
                await card_child_pid()

    before = signal.signal(signal.SIGTERM, lambda *_: None)  # in place of the web server's, which the stop goes on with
    try:
        asyncio.run(scenario())
    finally:
        signal.signal(signal.SIGTERM, before)


def test_the_card_process_has_no_secret_and_says_what_it_is(monkeypatch, caplog):
    monkeypatch.setenv("MONGODB_URL", "not-for-the-child")

    async def scenario():
        assert "not-for-the-child" not in (await in_card_process(eval, "dict(__import__('os').environ)", limit_s=5)).values()
        with pytest.raises(PdfTooHeavy):
            await in_card_process(os._exit, 1, limit_s=5)

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    [said] = [record.getMessage() for record in caplog.records if "was ended" in record.getMessage()]
    assert said.startswith("the card process was ended")


def test_a_card_child_that_has_used_much_memory_is_replaced():
    async def scenario():
        first = await card_child_pid()
        assert (await in_card_process(keep, 50, limit_s=5))[0] == first == await card_child_pid()
        await in_card_process(keep, 200, limit_s=5)
        assert gone(first) and await card_child_pid() != first

    asyncio.run(scenario())


@pytest.mark.skipif(not LINUX, reason="only Linux limits the memory of a process (RLIMIT_AS); CI runs this")
def test_the_memory_of_the_card_process_is_limited(caplog):
    """The PDF process may take more than twice as much."""

    async def scenario():
        with pytest.raises(PdfTooHeavy):
            await in_card_process(keep, 650, limit_s=5)
        assert await card_child_pid()
        assert await in_pdf_process(keep, 650, limit_s=5)

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    [said] = [record.getMessage() for record in caplog.records if "was ended" in record.getMessage()]
    assert "over its memory limit of 600 MB" in said


# --- the picture ---

REPO = Path(__file__).resolve().parents[2]
RED = (255, 0, 0)
PAPER = (244, 239, 227)
# As the page renderer writes one (packages/manga-render): the tones of a page are patterns.
TONE = (
    '<defs><pattern id="tone" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">'
    '<rect width="5" height="5" fill="#fff"/><circle cx="2.5" cy="2.5" r="1.45" fill="#141414"/></pattern></defs>'
)
RED_ALL_OVER = '<rect width="1000" height="1500" fill="#f00"/>'


def page_of(inside: str, before: str = "") -> str:
    return (
        f'{before}<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1000 1500" '
        f'width="1000" height="1500">{inside}</svg>'
    )


@functools.lru_cache
def sample_pages() -> list[str]:
    """Real pages, with their embedded fonts as they were stored."""
    package = json.loads(gzip.decompress((REPO / "backend/samples/andersen/sample.json.gz").read_bytes()))
    return [page["svg"] for page in package["pages"]]


@functools.lru_cache
def card(svg: str = page_of(""), title="Four Tales", author="Andersen", handle="sample", page=None, pages=18, spine="green") -> bytes:
    return draw(svg, title, author, handle, page, pages, spine)


class Picture:
    def __init__(self, png: bytes) -> None:
        import fitz

        assert png.startswith(b"\x89PNG")
        pixels = fitz.Pixmap(png)
        self.size = pixels.width, pixels.height
        self.pixels = pixels.samples  # four bytes each, the last of them says how much of the ground can be seen

    def area(self, left: int, top: int, right: int, bottom: int) -> bytes:
        return b"".join(self.pixels[4 * (1200 * y + left) : 4 * (1200 * y + right)] for y in range(top, bottom))

    def colours(self, *area: int) -> list[tuple]:
        part = self.area(*area)
        return list(zip(part[0::4], part[1::4], part[2::4]))

    def at(self, x: int, y: int) -> tuple:
        return self.colours(x, y, x + 1, y + 1)[0]


EVERYTHING = (0, 0, 1200, 630)
MIDDLE = (270, 300)  # of the page
AROUND_THE_PAGE = ((0, 0, 80, 630), (495, 0, 1200, 630), (0, 0, 1200, 25), (0, 617, 1200, 630))


def test_the_picture_has_its_size_and_the_page_its_place():
    picture = Picture(card(page_of(RED_ALL_OVER)))
    assert picture.size == (1200, 630)
    assert picture.at(*MIDDLE) == picture.at(110, 60) == picture.at(450, 570) == RED
    assert picture.at(60, 100) == PAPER and RED not in picture.colours(480, 0, 1200, 630)
    assert picture.at(475, 300) == (23, 20, 15)  # the page's shadow


# The same table stands in frontend/components/shelf/spine.test.ts: the picture and the app give a book one colour.
SPINE_OF = {
    "321d8d99844b3fb2884c6bfa": "green",
    "91d062b18d92b70b153c5028": "green",
    "ffffffffffffffffffffffff": "sky",
    "1299c0bd0f84fc7722eeb820": "sky",
    "4c89809b862a4dbbbe431ac6": "sun",
    "dc20c50ffc21e38ae56233be": "sun",
    "000000000000000000000001": "ink",
    "6b2ce12b262b402e236efeed": "ink",
    "07c683a831a8a4db8a11a3b1": "cream",
    "db77ade08795a939a21e065c": "cream",
}


def test_a_book_has_the_colour_that_its_cover_has_in_the_app():
    assert {book: spine_colour(book) for book in SPINE_OF} == SPINE_OF
    tokens = (REPO / "frontend/app/tokens.css").read_text()
    assert dict(re.findall(r"--app-spine-(\w+): (#\w{6});", tokens)) == SPINES


def test_the_strip_at_the_edge_has_the_colour_of_the_cover():
    for name, value in SPINES.items():
        strip = Picture(card(spine=name)).colours(0, 0, 34, 630)
        assert set(strip) == {tuple(bytes.fromhex(value[1:]))}, name


def test_a_page_cannot_leave_its_place():
    beyond = Picture(card(page_of('<rect x="-9000" y="-9000" width="20000" height="20000" fill="#f00"/>')))
    assert beyond.at(*MIDDLE) == RED and all(beyond.area(*box) == Picture(card()).area(*box) for box in AROUND_THE_PAGE)
    moved = f'<g transform="translate(1500 0) scale(3)">{RED_ALL_OVER}</g><text x="1400" y="700" font-size="300" fill="#f00">HERE</text>'
    assert card(page_of(moved)) == card()


@pytest.mark.parametrize("kind", ["pattern", "linearGradient", "g"])
def test_a_page_cannot_paint_our_own_part(kind):
    """What we draw ourselves is found by a name, and a page may use the same one."""
    size = 'width="1000" height="1500" patternUnits="userSpaceOnUse"'
    for name in re.findall(r' id="([^"]+)"', _card("", "Four Tales", "Andersen", "sample", None, 18, "green")):
        page = page_of(f'<{kind} id="{name}" {size}>{RED_ALL_OVER}<stop stop-color="#f00"/></{kind}>'.replace("<g ", '<g fill-opacity="0" '))
        drawn, plain = Picture(card(page)), Picture(card())
        assert all(drawn.area(*box) == plain.area(*box) for box in AROUND_THE_PAGE), name


def test_a_grey_tone_is_grey():
    """The way that PyMuPDF draws an SVG has no patterns: a tone comes out black."""
    tone = Picture(card(page_of(TONE + '<rect width="1000" height="1500" fill="url(#tone)"/>'))).colours(200, 200, 300, 300)
    assert all(90 < value < 250 for pixel in tone for value in pixel), set(tone)
    assert 170 < sum(sum(pixel) for pixel in tone) / (3 * len(tone)) < 220  # a quarter of it is ink


def test_a_real_page_is_drawn_whole():
    """Nothing of it is left out but what is not drawn: a page with a new kind of element needs a new line in ``_PARTS``."""
    not_drawn = r"<(style|title|desc)\b.*?</\1>"
    for svg in sample_pages():
        want = re.findall(r"<([a-zA-Z]+)[ >/]", re.sub(not_drawn, "", svg, flags=re.S))
        assert ["svg", *re.findall(r"<([a-zA-Z]+)", parts_of(svg))] == want
        assert "PS " not in parts_of(svg)
    picture = Picture(card(sample_pages()[0]))
    colours = set(picture.colours(100, 60, 440, 560))
    assert len(colours) > 200 and min(map(sum, colours)) < 120 and max(map(sum, colours)) > 740


def test_the_heaviest_pages_of_the_sample_fit_in_the_limits():
    """One after the other, as they come. Only Linux holds the process to its memory (see above)."""

    async def scenario():
        for page in (3, 12, 13, 2):
            await in_card_process(draw, sample_pages()[page - 1], "Four Tales", "Andersen", "sample", page, 18, "green", limit_s=10)

    asyncio.run(scenario())


def _wants_800_mb() -> str:
    """600 000 lines of 60 points each."""
    line = f'<path d="M0 0{"L1 1" * 60}"/>'
    parts = f'<g id="a0">{line * 10}</g>' + "".join(f'<g id="a{n + 1}">{f"""<use href="#a{n}"/>""" * 10}</g>' for n in range(3))
    return page_of(f'<defs>{parts}</defs>{"""<use href="#a3"/>""" * 60}')


@pytest.mark.skipif(not LINUX, reason="only Linux limits the memory of a process (RLIMIT_AS); CI runs this")
def test_a_page_that_wants_more_memory_than_there_is():
    """The drawing library ends the process when it gets no more. The next picture is drawn in a new one."""

    async def scenario():
        with pytest.raises(PdfTooHeavy) as error:
            await in_card_process(draw, _wants_800_mb(), "Four Tales", "Andersen", "sample", None, 18, "green", limit_s=60)
        assert "time limit" not in str(error.value)
        assert await in_card_process(draw, page_of(""), "Four Tales", "Andersen", "sample", None, 18, "green", limit_s=10) == card()

    asyncio.run(scenario())


def test_every_element_that_the_page_renderer_writes_is_drawn():
    """Its elements stand in its sources as ``<name attribute=``."""
    svg_has = set(
        "a circle clipPath defs ellipse feImage filter foreignObject g image line linearGradient marker mask path pattern "
        "polygon polyline radialGradient rect stop svg switch symbol text textPath tspan use".split()
    )
    sources = [path.read_text() for path in (REPO / "packages/manga-render/src").rglob("*.ts")]
    written = {name for source in sources for name in re.findall(r"<([a-zA-Z]+) [a-z]", source)} & svg_has
    assert {"path", "pattern", "clipPath", "tspan"} <= written
    for name in written - {"svg"}:
        assert f"<{name}" in parts_of(page_of(f"<{name}/>")), name


# --- letters ---


def test_the_letters_of_a_page_are_those_of_its_fonts():
    def lettered(family: str, text: str = "Once upon a time") -> bytes:
        return card(page_of(f'<text x="100" y="700" font-size="120" font-family="{family}">{text}</text>'))

    comic, bangers = lettered("PS Comic"), lettered("PS Bangers")
    assert len({comic, bangers, card()}) == 3
    assert lettered("Arial") == comic  # any other is the one of the words
    assert lettered("PS&#32;Comic") == comic and lettered("PS Bangers", "Once<!-- --> upon<![CDATA[ a ]]>time") == bangers


@pytest.mark.parametrize("where", ["title", "author", "page"])
def test_letters_that_no_font_has_are_no_empty_boxes(where):
    """A box looks the same whatever letter it stands for. So two texts are told apart where there are letters, and the
    picture is the one with no text where there are none."""

    def drawn(text: str) -> bytes:
        if where == "page":
            return card(page_of(f'<text x="100" y="700" font-size="90" font-family="PS Comic">{text}</text>'))
        return card(**{where: text})

    nothing = drawn("")
    for one, another in (("銀河鉄道", "羅生門物"), ("Чайка", "Война"), ("Łódź", "Żółw"), ("Ödipus", "Ägypte")):
        assert len({drawn(one), drawn(another), nothing}) == 3, one
    for text in ("हिन्दी की कहानी", "ألف ليلة وليلة", "한국어 이야기", "👩‍🚀🎉", "\u202e\u200b", " \n "):
        assert drawn(text) == nothing, text
    # a picture letter is left out of its text, and an accent is written in two ways
    assert drawn("Four Tales 🎉❤️") == drawn("Four Tales") == drawn("  Four\n\tTales ") or where == "page"
    assert drawn("Ro\u0301za") == drawn("Róza") != nothing


def test_a_title_is_whole_or_not_there():
    """Half of a name is another name."""
    nothing = card(title="")
    assert card(title="Rama राम and Sita") == nothing
    assert card(author="Kalidasa कालिदास") == card(author="")
    assert card(title="राम", author="Andersen") == card(title="", author="Andersen") != card(title="", author="")


@pytest.mark.parametrize("where", ["title", "author"])
def test_a_sign_of_money_or_of_maths_is_part_of_a_name(where):
    """"5 ₹ a day" is not "5 a day". The rupee sign and some others are only in the font of the numbers."""

    def drawn(text: str) -> bytes:
        return card(**{where: text})

    for one, another in (("₹500 a Day", "500 a Day"), ("5 ₹ a day", "5 a day"), ("₹5", "₩5"), ("$9", "9"), ("1 + 1 = 2", "1 1 2"), ("a ≤ b", "a ≥ b"), ("|x|", "x")):
        assert len({drawn(one), drawn(another), drawn("")}) == 3, one
    for text in ("5 ₪ a day", "₿ and I", "A ⊗ B"):  # none of our fonts has it
        assert drawn(text) == drawn(""), text


@pytest.mark.parametrize("text", [
    RED_ALL_OVER, f"</text>{RED_ALL_OVER}<text>", f"]]>{RED_ALL_OVER}", '"/><image href="/etc/hosts"/>', "&#60;b&#62; &amp; &lol;", "a < b && c > d",
    "'\"`${7*7}{{7*7}}%s", "<!--", "<![CDATA[", "\x00\x01\ufffe nothing",
])  # fmt: skip
@pytest.mark.parametrize("where", ["title", "author", "handle"])
def test_no_text_is_code(where, text):
    picture = Picture(card(**{where: text}))
    assert picture.size == (1200, 630) and RED not in picture.colours(*EVERYTHING)
    assert card(**{where: "a < b"}) != card(**{where: "a  b"})  # it is shown, and shown as it is


LONG = ["word " * 60, "x" * 300, "W" * 300, "物" * 300, "The Extraordinarily Incomprehensible Misunderstanding", "i" * 13, "a " * 150, "🎉" * 300 + "Four"]


@pytest.mark.parametrize("text", LONG, ids=lambda text: f"{text[:5]} {len(text)}")
@pytest.mark.parametrize("page", [None, 12])
def test_a_long_text_stays_in_its_place(page, text):
    empty = Picture(card(title="", author="", page=page))
    for more in ({"title": text}, {"title": text, "author": text, "handle": "w" * 20}):
        picture = Picture(card(**{"author": "", "page": page} | more))
        for box in ((0, 0, 535, 630), (1141, 0, 1200, 630), (500, 0, 1200, 60), (500, 496, 1200, 630)):
            assert picture.area(*box) == empty.area(*box), box
        assert picture.area(535, 130, 1141, 496) != empty.area(535, 130, 1141, 496)


def test_a_title_as_long_as_a_book_takes_no_time():
    begun = time.process_time()  # not the clock on the wall: other programs can keep the machine busy
    for text in ("a " * 500_000, "a" * 1_000_000, "🎉" * 1_000_000):
        card(title=text, author=text)
    assert time.process_time() - begun < 6  # it takes 1.3, and most of that is the drawing


def test_what_is_said_of_the_pages():
    whole, one = card(pages=18), card(pages=1)
    third = card(page=3, pages=18)
    assert len({whole, one, third, card(page=3, pages=19), card(page=4, pages=18)}) == 5


# --- a page that was made to do harm ---


@pytest.fixture(scope="module")
def bait(tmp_path_factory):
    """A red picture on the disk, and a server that would give it to whoever asks. Gives its places."""
    import fitz

    pixels = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 8, 8), False)
    pixels.set_rect(pixels.irect, RED)
    png = tmp_path_factory.mktemp("bait") / "red.png"
    png.write_bytes(pixels.tobytes("png"))
    png.with_suffix(".svg").write_text(page_of(f'<g id="all">{RED_ALL_OVER}</g>'))
    server = socket.create_server(("127.0.0.1", 0))
    server.setblocking(False)
    yield png, f"http://127.0.0.1:{server.getsockname()[1]}/red.png"
    with pytest.raises(BlockingIOError):  # nobody came
        server.accept()
    server.close()


def _everywhere(address: str) -> dict[str, str]:
    """An element that loads this address, in every place and spelling that came to mind."""
    size = 'width="1000" height="1500"'
    image = f'<image href="{address}" {size}/>'
    return {
        "plain": image,
        "with the old attribute": f'<image xlink:href="{address}" {size}/>',
        "with both": f'<image href="#x" xlink:href="{address}" {size}/>',
        "with a prefix": f'<x:image xmlns:x="http://www.w3.org/2000/svg" href="{address}" {size}/>',
        "with a prefix around it": f'<g xmlns:x="http://www.w3.org/2000/svg"><x:g><x:image href="{address}" {size}/></x:g></g>',
        "with an attribute of another name": f'<image xmlns:y="http://www.w3.org/1999/xlink" y:href="{address}" {size}/>',
        "with a letter in code": image.replace("href=\"", "href=\"&#x20;").replace("image", "image\n"),
        "in capitals": image.replace("image", "IMAGE"),
        "in a part that is known": f"<g><defs><g id='i'>{image}</g></defs><use href='#i'/></g>",
        "in a part that is not": f"<a><switch>{image}</switch></a>",
        "in a symbol": f'<symbol id="s">{image}</symbol><use href="#s"/>',
        "in a pattern": f'<pattern id="p" {size} patternUnits="userSpaceOnUse">{image}</pattern><rect {size} fill="url(#p)"/>',
        "in a page in the page": f"<svg {size}>{image}</svg>",
        "in HTML": f"<foreignObject {size}><img xmlns='http://www.w3.org/1999/xhtml' src='{address}'/></foreignObject>",
        "in a text": f'<text x="0" y="0">{image}</text>',
        "after a comment": f"<!-- --><!--><g>-->{image}<!--</g>-->",
        "in a comment": f"<!--{image}-->",
        "as letters": f"<![CDATA[{image}]]>",
        "in a filter": f'<filter id="f"><feImage href="{address}"/></filter><rect {size} filter="url(#f)"/>'.replace("<rect", '<g fill="none"><rect').replace(")\"/>", ")\"/></g>"),
        "as a use": f'<use href="{address}"/><use href="{Path(address).with_suffix(".svg")}#all"/><use xlink:href="{address}#all"/>',
        "as a fill": f'<rect {size} fill="url({address})" fill-opacity="0"/>',
        "as a style": f"<rect {size} style=\"fill:none;background:url('{address}');marker:url('{address}#a')\" fill=\"none\"/>",
        "as a style sheet": f'<?xml-stylesheet href="{address}"?><style>@import url("{address}");</style>',
    }  # fmt: skip


@pytest.mark.parametrize("way", _everywhere("x"))
def test_a_page_loads_no_file_and_no_address(bait, way):
    file, address = bait
    for one in (str(file), f"file://{file}", address, "data:image/png;base64," + base64.b64encode(file.read_bytes()).decode()):
        assert card(page_of(_everywhere(one)[way])) == card(), one


def test_there_are_two_locks():
    """No element that loads something, and no address in one that does not. Each alone keeps the files above out."""
    assert parts_of(page_of('<image href="#a"/><g><image href="#a"/></g>')) == "<g></g>"
    assert parts_of(page_of('<use href="a.svg#b" x="1"/><use xlink:href="/a"/><use href=" #a"/>')) == '<use x="1"></use><use></use><use></use>'
    assert parts_of(page_of('<use xlink:href="#a"/>')) == '<use href="#a"></use>'
    ours = '<rect clip-path="url(#a)" fill="url(#b)"></rect>'
    assert parts_of(page_of(ours)) == ours
    for name in ("fill", "stroke", "clip-path", "mask", "marker-start", "cursor", "anything"):
        for value in ("url(a.svg#b)", "url(/a)", "URL('file:///a#b')", "url( '#a')", "url( #a)", "url(&#10;/a)", "none url(//a)", "url(#a) url(/a)", "u\\72l(/a)", "url(#a\\)"):
            assert parts_of(page_of(f'<rect {name}="{value}" x="1"/>')) == '<rect x="1"></rect>', (name, value)


def test_without_the_cleaning_a_file_would_be_loaded(bait):
    """The test above can fail: this is what the drawing library does by itself."""
    import resvg_py

    page = page_of(_everywhere(str(bait[0]))["plain"])
    assert Picture(resvg_py.svg_to_bytes(svg_string=page, skip_system_fonts=True)).at(500, 700) == RED


@pytest.mark.parametrize("style", [
    "<style>rect{fill:#f00}</style>", '<style type="text/css"><![CDATA[rect{fill:#f00 !important}]]></style>', "<STYLE>rect{fill:#f00}</STYLE>",
    '<x:style xmlns:x="http://www.w3.org/2000/svg">rect{fill:#f00}</x:style>', "<style>rect{fill:#<!-- -->f00}</style>", "<defs><style>*{fill:#f00}</style></defs>",
])  # fmt: skip
def test_a_style_sheet_is_left_out(style):
    grey = '<rect width="1000" height="1500" fill="#888"/>'
    assert card(page_of(style + grey)) == card(page_of(grey + style)) == card(page_of(grey))


LAUGHS = '<!DOCTYPE svg [<!ENTITY a "ha">' + "".join(f'<!ENTITY {b} "{f"&{a};" * 10}">' for a, b in zip("abcdefghi", "bcdefghij")) + "]>"


@pytest.mark.parametrize("svg", [
    page_of("<text>&j;</text>", LAUGHS),
    page_of("&i;", f"<!DOCTYPE svg [<!ENTITY i '{RED_ALL_OVER}'>]>"),
    page_of("&i;", '<!DOCTYPE svg [<!ENTITY i SYSTEM "file:///etc/hosts">]>'),
    page_of("", '<!DOCTYPE svg SYSTEM "http://127.0.0.1:9/x.dtd">'),
    page_of("", '<!DOCTYPE svg [<!ATTLIST rect fill CDATA "#f00">]>'),
    page_of("", '<?xml version="1.0"?>\n<!-- --><!DOCTYPE svg>'),
    page_of("&nbsp;"), page_of("<g>"), page_of("</g>"), page_of("<y:g/>"), page_of("<g a='1' a='2'/>"), page_of("&#0;"), page_of("<&#105;mage/>"),
    page_of("") + page_of(""), "", "x", "<svg/>", '<svg xmlns="http://www.w3.org/1999/xhtml"/>', '<g xmlns="http://www.w3.org/2000/svg"/>',
    page_of("<g>" * 5000 + "</g>" * 5000), page_of("<a>" * 5000 + "</a>" * 5000),
], ids=lambda svg: re.sub(r"\s+", " ", svg)[:40])  # fmt: skip
def test_what_is_no_page_is_refused_at_once(svg):
    begun = time.process_time()
    with pytest.raises(NotDrawable):
        card(svg)
    assert time.process_time() - begun < 1


def test_another_encoding_is_only_a_word():
    red = page_of(RED_ALL_OVER)
    assert card(f'<?xml version="1.0" encoding="utf-7"?>{red}') == card(f'<?xml version="1.0" encoding="UTF-16"?>{red}') == card(red)


def test_a_filter_as_large_as_a_wall_is_left_out():
    wall = '<filter id="f" x="-9999" y="-9999" width="99999" height="99999"><feGaussianBlur stdDeviation="9999"/></filter>'
    for sent in ('filter="url(#f)"', 'filter="blur(9999)"', "style='filter:blur(9999)'"):
        assert card(page_of(f'{wall}<g {sent}>{RED_ALL_OVER}</g>')) == card(page_of(RED_ALL_OVER))


# --- the font files ---


def test_the_fonts_are_the_repository_s_own_and_have_their_licence():
    files = {path.name: path.read_bytes() for path in FONTS.iterdir()}
    pages = {path.name: path.read_bytes() for path in (REPO / "packages/manga-render/fonts").iterdir()}
    assert pages.items() <= files.items()  # a page has the same letters here as in the reader
    licences = {re.sub(r"OFL-|\.txt", "", name) for name in files if name.endswith(".txt")}
    assert licences == {name.partition("-")[0] for name in files if name.endswith(".ttf")}
    assert all(b"SIL Open Font License, Version 1.1" in files[f"OFL-{family}.txt"] for family in licences)


# --- who gets it ---

OWNER = "owner@example.test"
NOT_FOUND, NOTHING, TOO_HEAVY = {"detail": "Book not found"}, {"detail": "Nothing is here."}, {"detail": "This page can't be drawn as a picture."}
GREEN_ALL_OVER, BLUE_ALL_OVER = RED_ALL_OVER.replace("#f00", "#0f0"), RED_ALL_OVER.replace("#f00", "#00f")


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_cards", OWNER_EMAIL=OWNER, **env)


async def _draw_page(edition_id: str, number: int, inside: str) -> None:
    """The page as the runner stores a drawn one."""
    from app.documents import EditionPage

    svg = inside if inside.startswith("<svg") else page_of(inside)
    drawn = {"status": "accepted", "svg": svg, "svg_hash": hashlib.sha256(svg.encode()).hexdigest(), "section_id": "s1"}
    await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": number}, {"$set": drawn}, upsert=True)


async def _drawn(owner, visibility="public", *pages: str, **fields):
    """A manga of three pages, the last of them not drawn, unless ``pages`` says what is on them."""
    from app.documents import Edition

    book = await _manga(owner, visibility=visibility, **{"title": "Four Tales", "author": "Hans Christian Andersen (Project Gutenberg #1597)"} | fields)
    pages = pages or (RED_ALL_OVER, GREEN_ALL_OVER)
    for number, inside in enumerate(pages, 1):
        await _draw_page(book.feed_edition_id, number, inside)
    await Edition.find(Edition.book_id == str(book.id)).update({"$set": {"page_total": len(pages) + 1}})
    return book


async def _card_of(maker, book) -> str:
    """The maker turns the link on. Gives the picture's address."""
    from app.documents import LibraryBook

    await _link(maker, book)
    return (await LibraryBook.get(book.id)).share_card


def _count_drawings(monkeypatch) -> list:
    """What was sent to the process of the cards from here on."""
    from app import cards

    sent = []

    async def counted(function, *args, limit_s):
        sent.append(args)
        return await in_card_process(function, *args, limit_s=limit_s)

    monkeypatch.setattr(cards, "in_card_process", counted)
    return sent


def _files() -> list[Path]:
    from app.settings import get_settings

    return sorted(path for path in (get_settings().cache_dir / "cards").rglob("*") if path.is_file())


@needs_mongo
def test_everybody_gets_the_picture_of_a_public_manga(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book = await _drawn(writer)
        for person in (None, await _maker("reader"), writer, await make_user("owner")):
            async with await _as(person) as api:
                whole, one = await api.get(f"/cards/m/{book.id}.png"), await api.get(f"/cards/m/{book.id}/2.png")
            for answer in (whole, one):
                assert (answer.status_code, answer.headers["content-type"]) == (200, "image/png")
                assert answer.headers["cache-control"] == "public, max-age=600" and "x-robots-tag" not in answer.headers
            assert whole.content == card(page_of(RED_ALL_OVER), "Four Tales", "Hans Christian Andersen", "writer", None, 2, spine_colour(str(book.id)))
            assert one.content == card(page_of(GREEN_ALL_OVER), "Four Tales", "Hans Christian Andersen", "writer", 2, 3, spine_colour(str(book.id)))

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_nobody_gets_the_picture_of_a_manga_that_is_not_public(monkeypatch, tmp_path):
    """Not even its maker: who asks makes no difference. A private one, a hidden one, one with no first page yet, one with no
    owner, and one whose owner is gone answer as an id that no book has."""

    async def scenario():
        writer, site_owner = await _maker("writer"), await make_user("owner")
        private = await _drawn(writer, "private")
        link = await _link(writer, private)
        hidden, never_drawn = await _drawn(writer), await _drawn(writer)
        async with await _as(site_owner) as api:
            await _hide(api, hidden)
        await never_drawn.set({"feed_at": None})
        closed = [private, hidden, never_drawn, await _drawn(None), await _drawn("a" * 24)]
        for person in (None, await _maker("reader"), writer, site_owner):
            async with await _as(person) as api:
                for end in (".png", "/1.png", "/9.png"):
                    unknown = await api.get(f"/cards/m/{'f' * 24}{end}")
                    assert (unknown.status_code, unknown.json()) == (404, NOT_FOUND)
                    for book in closed:
                        for headers in ({}, {"X-Share-Link": link}):
                            assert _whole(await api.get(f"/cards/m/{book.id}{end}", headers=headers)) == _whole(unknown)
        assert not _files()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_secret_address_gives_the_picture_of_its_manga(monkeypatch, tmp_path):
    async def scenario():
        writer, site_owner = await _maker("writer"), await make_user("owner")
        book, other = await _drawn(writer, "private"), await _drawn(writer, "private", BLUE_ALL_OVER)
        address, address_of_other = await _card_of(writer, book), await _card_of(writer, other)
        async with await _as(None) as api:
            answer = await api.get(f"/cards/s/{address}.png")
            assert (answer.status_code, answer.headers["cache-control"]) == (200, "private, max-age=600")
            assert answer.headers["x-robots-tag"] == "noindex"
            assert answer.content == card(page_of(RED_ALL_OVER), "Four Tales", "Hans Christian Andersen", "writer", None, 2, spine_colour(str(book.id)))
            assert Picture((await api.get(f"/cards/s/{address_of_other}.png")).content).at(*MIDDLE) == (0, 0, 255)

            nothing = await api.get(f"/cards/s/{'x' * 43}.png")
            assert (nothing.status_code, nothing.json()) == (404, NOTHING)

            async def is_nothing(what) -> bool:
                return _whole(await api.get(f"/cards/s/{what}.png")) == _whole(nothing)

            link = await _link(writer, book)
            for wrong in (link, book.id, address[:-1], address + "x", address.swapcase(), "null", "%00", "x" * 5000):
                assert await is_nothing(wrong), wrong
            async with await _as(site_owner) as theirs:
                await _hide(theirs, book)
                assert await is_nothing(address)
                await _hide(theirs, book, False)
                assert not await is_nothing(address)
            await _turn_off(writer, book)
            assert await is_nothing(address)
            again = await _card_of(writer, book)
            assert again != address and await is_nothing(address) and not await is_nothing(again)
            await _switch(writer, book, "public")
            assert not await is_nothing(again)  # as the link itself
            await _switch(writer, book, "private")
            assert await is_nothing(again)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_file_on_the_disk_opens_nothing(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book = await _drawn(writer)
        async with await _as(None) as api:
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 200
            [file] = _files()
            await _switch(writer, book, "private")
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 404
            assert file.exists()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("ending", ["it is drawn", "it cannot be drawn", "the line is full", "it is gone"])
def test_a_manga_that_is_closed_while_its_picture_is_drawn(monkeypatch, tmp_path, ending):
    """However the drawing ends, the answer is that of an address that nothing has."""

    async def scenario():
        from app import cards

        writer = await _maker("writer")
        public, private = await _drawn(writer), await _drawn(writer, "private")
        secret, closed = await _card_of(writer, private), []

        async def picture(book, *_):
            await (_switch(writer, book, "private") if book.id == public.id else _turn_off(writer, book))
            closed.append(book.id)
            if ending == "it cannot be drawn":
                raise cards.CardNotDrawn("it took too long")
            if ending == "the line is full":
                raise PdfBusy("too many calls are waiting")
            return None if ending == "it is gone" else b"the picture"

        monkeypatch.setattr(cards, "picture", picture)
        async with await _as(None) as api:
            for address, nothing in ((f"m/{public.id}", f"m/{'f' * 24}"), (f"m/{public.id}/1", f"m/{'f' * 24}/1"), (f"s/{secret}", f"s/{'x' * 43}")):
                if address.endswith("/1"):
                    await _switch(writer, public, "public")
                assert _whole(await api.get(f"/cards/{address}.png")) == _whole(await api.get(f"/cards/{nothing}.png"))
        assert closed == [public.id, public.id, private.id]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_that_is_not_drawn_has_no_picture(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import EditionPage

        writer = await _maker("writer")
        book, other = await _drawn(writer), await _drawn(writer)
        async with await _as(None) as api:
            for number in (3, 4, 10_000):
                answer = await api.get(f"/cards/m/{book.id}/{number}.png")
                assert (answer.status_code, answer.json()) == (404, {"detail": "This page is not drawn."}), number
            for number in (0, -1, 10_001, 10**30, "x", "1e3", "%2e%2e"):
                assert (await api.get(f"/cards/m/{book.id}/{number}.png")).status_code == 422, number
            await EditionPage.find(EditionPage.edition_id == book.feed_edition_id, EditionPage.page_number == 1).update({"$set": {"status": "failed"}})
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 404
            assert (await api.get(f"/cards/m/{book.id}/2.png")).status_code == 200
            await other.set({"feed_edition_id": book.feed_edition_id})  # it is no edition of this book
            assert (await api.get(f"/cards/m/{other.id}/2.png")).status_code == 404

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_and_its_picture_are_of_one_edition_while_a_newer_one_is_drawn(monkeypatch, tmp_path):
    """The page is what the reader draws: of the edition that the book names (``feed_edition_id``)."""

    async def scenario():
        from app.documents import Edition
        from app.feed import enter_feed

        writer = await _maker("writer")
        public, private = await _drawn(writer), await _drawn(writer, "private")
        address, link = await _card_of(writer, private), await _link(writer, private)
        newer = {}
        for book in (public, private):
            newer[book.id] = await _edition(book, "drawing", {})
            await _draw_page(newer[book.id], 2, BLUE_ALL_OVER)  # its page 1 is not drawn yet
        await Edition.find_all().update({"$set": {"page_total": 3}})

        async def shown(api, book, number: int, headers: dict) -> tuple[str, str]:
            edition_id = (await api.get(f"/books/{book.id}", headers=headers)).json()["feed_edition_id"]
            return edition_id, (await api.get(f"/editions/{edition_id}/pages/{number}", headers=headers)).json()["svg"]

        async with await _as(None) as api:
            for book, headers in ((public, {}), (private, {"X-Share-Link": link})):
                for in_the_feed, first, second in ((book.feed_edition_id, RED_ALL_OVER, GREEN_ALL_OVER), (newer[book.id], BLUE_ALL_OVER, BLUE_ALL_OVER)):
                    if in_the_feed == newer[book.id]:
                        await _draw_page(in_the_feed, 1, BLUE_ALL_OVER)
                        await enter_feed(str(book.id), in_the_feed, NOW)
                    for number, inside in ((1, first), (2, second)):
                        assert await shown(api, book, number, headers) == (in_the_feed, page_of(inside))
                        picture = f"/cards/m/{book.id}/{number}.png" if book is public else f"/cards/s/{address}.png"
                        on_it = (number, 3) if book is public else (None, 2)
                        expected = card(page_of(inside if book is public else first), "Four Tales", "Hans Christian Andersen", "writer", *on_it, spine_colour(str(book.id)))
                        assert (await api.get(picture)).content == expected, (picture, in_the_feed)

    _run(monkeypatch, tmp_path, scenario)


# --- the part that the link names ---


def _wrong_parts(book, good: str, *others: str) -> list[str]:
    """What stands after the "?": a part that the book does not have, or nothing that could be one. ``good``: one that it has."""
    wide = quote("".join(chr(ord(one) + 0xFEE0) for one in good))  # the same letters and numbers, in the forms of the Far East
    of_a_part = [*others, str(book.id), "f" * 24, "", " ", "null", "1", "-1", good[:-1], good + "0", good * 200, "a" * 5000, wide, f"{good},{good}", f"{good}/", f"../{good}"]
    odd = [f"%20{good}", f"{good}%20", f"+{good}", f"{good}%0A", f"{good}%0D%0Ax:y", f"{good}%00", f"%22{good}%22", f"%25{ord(good[0]):02x}{good[1:]}", "%FF%FE", "%", "%zz", "%7B%22$ne%22:1%7D"]
    twice = [f"part={one}&part={two}" for one, two in ((good, good), (good, others[0]), (others[0], good), (good, ""), ("", good))]
    another_name = [f"{name}={good}" for name in ("Part", "PART", "part%00", "%20part", "part[]", "part[$ne]", "part.id", "edition", "edition_id")]
    if good.upper() != good:
        odd.append(good.upper())
    return ["part", *(f"part={one}" for one in of_a_part + odd), *twice, *another_name]


async def _with_a_part(writer, visibility="public", *pages: str) -> tuple:
    """A manga whose feed has one part, and a newer part of it with other pages. Gives the book and the newer part."""
    from app.documents import Edition

    book = await _drawn(writer, visibility)
    part = await _edition(book, "complete", {})
    for number, inside in enumerate(pages or (BLUE_ALL_OVER, RED_ALL_OVER, GREEN_ALL_OVER, BLUE_ALL_OVER), 1):
        await _draw_page(part, number, inside)
    await Edition.get_motor_collection().update_one({"_id": ObjectId(part)}, {"$set": {"page_total": 18}})
    return book, part


@needs_mongo
@pytest.mark.parametrize("viewer", ["guest", "member", "maker", "site owner"])
def test_a_wrong_part_is_as_none(monkeypatch, tmp_path, viewer):
    """Another book's, one that is not begun, nonsense: the same picture and the same refusal as without it, to the last header.
    So nobody learns from it that there is such a part somewhere."""

    async def scenario():
        writer, site_owner = await _maker("writer"), await make_user("owner")
        person = {"guest": None, "member": await _maker("reader"), "maker": writer, "site owner": site_owner}[viewer]
        book, good = await _with_a_part(writer)
        private, of_the_private = await _with_a_part(writer, "private")
        secret = await _card_of(writer, private)
        hidden, of_the_hidden = await _with_a_part(writer)
        async with await _as(site_owner) as api:
            await _hide(api, hidden)
        others = [(await _with_a_part(await _maker("another")))[1], of_the_hidden]
        begun = {}
        for one in (book, private):  # parts of the very book: with no page, and with all but the first
            not_begun = [await _edition(one, status, pages) for status, pages in (("complete", {}), ("drawing", {1: "pending"}), ("complete", {1: "failed"}))]
            for part in not_begun:
                await _draw_page(part, 2, BLUE_ALL_OVER)
            begun[one.id] = not_begun
        async with await _as(person) as api:
            for of_book, right, addresses, more in (
                (book, good, (f"m/{book.id}", f"m/{book.id}/2", f"m/{book.id}/3", f"m/{book.id}/4"), of_the_private),
                (private, of_the_private, (f"s/{secret}",), good),
            ):
                for address in addresses:
                    want = await api.get(f"/cards/{address}.png")
                    assert want.status_code == (404 if address.endswith(("/3", "/4")) else 200)
                    right_one = await api.get(f"/cards/{address}.png?part={right}")
                    assert (right_one.status_code, right_one.content != want.content) == (200, True), address
                    for query in _wrong_parts(of_book, right, more, *others, *begun[of_book.id]):
                        assert _whole(await api.get(f"/cards/{address}.png?{query}")) == _whole(want), (address, query)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_part_opens_no_manga(monkeypatch, tmp_path):
    """Its own part, or the link of the book beside it, is no help with a manga that is closed: the answer is that of an id that no
    book has, with the same words after the "?"."""

    async def scenario():
        writer, site_owner = await _maker("writer"), await make_user("owner")
        private, part = await _with_a_part(writer, "private")
        link, secret = await _link(writer, private), await _card_of(writer, private)
        (hidden, of_the_hidden), (undrawn, of_the_undrawn) = await _with_a_part(writer), await _with_a_part(writer)
        async with await _as(site_owner) as api:
            await _hide(api, hidden)
        await undrawn.set({"feed_at": None})
        public, of_the_public = await _with_a_part(writer)
        closed = [(private, part), (hidden, of_the_hidden), (undrawn, of_the_undrawn)]
        await _turn_off(writer, private)
        for person in (None, await _maker("reader"), writer, site_owner):
            async with await _as(person) as api:
                for end in (".png", "/1.png", "/9.png"):
                    for book, own in closed:
                        for query in (f"part={own}", f"part={of_the_public}", *_wrong_parts(book, own, of_the_public)[:8]):
                            unknown = await api.get(f"/cards/m/{'f' * 24}{end}?{query}")
                            assert (unknown.status_code, unknown.json()) == (404, NOT_FOUND)
                            for headers in ({}, {"X-Share-Link": link}):
                                assert _whole(await api.get(f"/cards/m/{book.id}{end}?{query}", headers=headers)) == _whole(unknown), query
                nothing = await api.get(f"/cards/s/{'x' * 43}.png")
                for query in ("", f"part={part}", f"part={of_the_public}"):
                    assert _whole(await api.get(f"/cards/s/{secret}.png?{query}")) == _whole(nothing)
        assert not _files()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_picture_is_of_the_part_that_the_link_names(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        (public, part), (private, of_the_private) = await _with_a_part(writer), await _with_a_part(writer, "private")
        secret = await _card_of(writer, private)

        def of(book, inside: str, page, pages: int) -> bytes:
            return card(page_of(inside), "Four Tales", "Hans Christian Andersen", "writer", page, pages, spine_colour(str(book.id)))

        async with await _as(None) as api:

            async def picture(address: str) -> bytes:
                answer = await api.get(f"/cards/{address}")
                assert answer.status_code == 200, address
                assert answer.headers["cache-control"] == ("private" if address.startswith("s/") else "public") + ", max-age=600"
                return answer.content

            assert await picture(f"m/{public.id}.png?part={part}") == of(public, BLUE_ALL_OVER, None, 4)
            assert await picture(f"m/{public.id}/2.png?part={part}") == of(public, RED_ALL_OVER, 2, 18)
            assert await picture(f"s/{secret}.png?part={of_the_private}") == of(private, BLUE_ALL_OVER, None, 4)
            # the older part by its name, which is the one in the feed, and what else may stand beside the name
            assert await picture(f"m/{public.id}/2.png?part={public.feed_edition_id}") == of(public, GREEN_ALL_OVER, 2, 3)
            for query in (f"utm_source=x&part={part}&fbclid=%FF", f"p%61rt=%{ord(part[0]):02x}{part[1:]}"):
                assert await picture(f"m/{public.id}.png?{query}") == of(public, BLUE_ALL_OVER, None, 4), query
            for number in (5, 18, 19, 10_000):  # a page that this part does not have
                for query in ("", f"?part={part}"):
                    answer = await api.get(f"/cards/m/{public.id}/{number}.png{query}")
                    assert (answer.status_code, answer.json()) == (404, {"detail": "This page is not drawn."}), (number, query)
            assert (await api.get(f"/cards/m/{public.id}/0.png?part={part}")).status_code == 422  # as without
            from app.feed import enter_feed

            await enter_feed(str(public.id), part, NOW)  # a link that was sent stays what it was
            assert await picture(f"m/{public.id}/2.png?part={public.feed_edition_id}") == of(public, GREEN_ALL_OVER, 2, 3)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_of_a_part_is_never_taken_from_another(monkeypatch, tmp_path):
    """The feed has page 2, and the part that is named does not."""

    async def scenario():
        book, part = await _with_a_part(await _maker("writer"), "public", BLUE_ALL_OVER)
        async with await _as(None) as api:
            assert (await api.get(f"/cards/m/{book.id}/2.png")).status_code == 200
            answer = await api.get(f"/cards/m/{book.id}/2.png?part={part}")
            assert (answer.status_code, answer.json()) == (404, {"detail": "This page is not drawn."})

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("ending", ["it is drawn", "it cannot be drawn", "the line is full", "it is gone"])
def test_the_gate_is_asked_again_when_a_part_was_drawn(monkeypatch, tmp_path, ending):
    """The manga is closed meanwhile, or the first page of the part is being drawn anew: then the part counts no longer, and the
    picture is the one without it."""

    async def scenario():
        from app import cards
        from app.documents import EditionPage

        writer = await _maker("writer")
        (public, part), (private, of_the_private) = await _with_a_part(writer), await _with_a_part(writer, "private")
        (stays, of_the_one_that_stays) = await _with_a_part(writer)
        secret, asked = await _card_of(writer, private), []
        now_drawn = cards.picture

        async def picture(book, page, hung_up, part):
            asked.append((book.id, part))
            if part is None:
                return await now_drawn(book, page, hung_up, part)
            if book.id == stays.id:
                await EditionPage.find(EditionPage.edition_id == part, EditionPage.page_number == 1).update({"$set": {"status": "pending"}})
            else:
                await (_switch(writer, book, "private") if book.id == public.id else _turn_off(writer, book))
            if ending == "it cannot be drawn":
                raise cards.CardNotDrawn("it took too long")
            if ending == "the line is full":
                raise PdfBusy("too many calls are waiting")
            return None if ending == "it is gone" else b"the picture"

        async with await _as(None) as api:
            without = _whole(await api.get(f"/cards/m/{stays.id}/2.png"))
            monkeypatch.setattr(cards, "picture", picture)
            for address, nothing, named in ((f"m/{public.id}/2", f"m/{'f' * 24}/2", part), (f"s/{secret}", f"s/{'x' * 43}", of_the_private)):
                got = _whole(await api.get(f"/cards/{address}.png?part={named}"))
                assert got == _whole(await api.get(f"/cards/{nothing}.png?part={named}")) and got[0] == 404
            assert _whole(await api.get(f"/cards/m/{stays.id}/2.png?part={of_the_one_that_stays}")) == without
        assert asked == [(public.id, part), (private.id, of_the_private), (stays.id, of_the_one_that_stays), (stays.id, None)]

    _run(monkeypatch, tmp_path, scenario)


# --- drawn once ---


def test_a_change_of_anything_on_it_is_another_file():
    from app.cards import key

    given = {"svg_hash": "a", "title": "b", "author": "c", "handle": "d", "page": 3, "pages": 18, "spine": "green"}
    others = {"svg_hash": "x", "title": "bc", "author": "", "handle": "D", "page": None, "pages": 19, "spine": "sky"}
    keys = [key(**given), *(key(**given | {name: value}) for name, value in others.items()), key(**given | {"title": "", "author": "bc"})]
    assert len(set(keys)) == len(keys) and all(re.fullmatch("[0-9a-f]{64}", one) for one in keys)
    assert key(**given) == keys[0] and key(**given | {"title": "../../\x00\ud800"}) not in keys


@needs_mongo
def test_a_picture_from_before_the_colours_is_not_used(monkeypatch, tmp_path):
    """Every strip was green then, and the name of the file did not tell."""

    async def scenario():
        writer = await _maker("writer")
        book = await _drawn(writer)
        async with await _as(None) as api:
            now = (await api.get(f"/cards/m/{book.id}.png")).content
            [file] = _files()
            art = hashlib.sha256(page_of(RED_ALL_OVER).encode()).hexdigest()
            for name in ([2, art, "Four Tales", "Hans Christian Andersen", "writer", None, 2], [2, art, "Four Tales", "Hans Christian Andersen", "writer", None, 2, spine_colour(str(book.id))]):
                old = file.with_name(f"{hashlib.sha256(json.dumps(name).encode()).hexdigest()}.png")
                assert old != file
                old.write_bytes(b"\x89PNG and green")
            file.unlink()
            assert (await api.get(f"/cards/m/{book.id}.png")).content == now

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_picture_is_drawn_once_until_something_on_it_changes(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book = await _drawn(writer)
        address = await _card_of(writer, await _drawn(writer, "private", title="../../../a"))
        sent = _count_drawings(monkeypatch)
        async with await _as(None) as api:

            async def drawings(path=f"/cards/m/{book.id}.png") -> int:
                sent.clear()
                answers = await asyncio.gather(*(api.get(path) for _ in range(4)))  # also when they come at once
                assert len({answer.content for answer in answers}) == 1 and answers[0].status_code == 200
                return len(sent)

            assert [await drawings(), await drawings()] == [1, 0]
            assert [await drawings(f"/cards/m/{book.id}/1.png"), await drawings(f"/cards/m/{book.id}/1.png")] == [1, 0]
            await book.set({"title": "Five Tales"})
            assert [await drawings(), await drawings()] == [1, 0] and sent == []
            await writer.set({"handle": "another"})
            assert [await drawings(), await drawings()] == [1, 0]
            await _draw_page(book.feed_edition_id, 1, BLUE_ALL_OVER)
            assert [await drawings(), await drawings()] == [1, 0]
            assert Picture((await api.get(f"/cards/m/{book.id}.png")).content).at(*MIDDLE) == (0, 0, 255)
            await _draw_page(book.feed_edition_id, 3, BLUE_ALL_OVER)  # one more page is drawn
            assert [await drawings(), await drawings()] == [1, 0]
            assert [await drawings(f"/cards/s/{address}.png"), await drawings(f"/cards/s/{address}.png")] == [1, 0]
        assert len(_files()) == 7 and all(re.fullmatch(r"[0-9a-f]{64}\.png", path.name) for path in _files())
        assert not list(tmp_path.rglob("*.part"))

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_is_said_of_a_book_that_is_named_after_its_file(monkeypatch, tmp_path):
    """The name of a file can tell more than its person means to: others read "Untitled book" everywhere."""

    async def scenario():
        book = await _drawn(await _maker("writer"), title="divorce papers final", title_from_file=True, author="")
        async with await _as(None) as api:
            answer = await api.get(f"/cards/m/{book.id}.png")
        assert answer.content == card(page_of(RED_ALL_OVER), "Untitled book", "", "writer", None, 2, spine_colour(str(book.id)))

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("author, shown", [
    ("Hans Christian Andersen (Project Gutenberg #1597)", "Hans Christian Andersen"), ("  A \n B [ed.]  C ", "A B C"), ("A (b", "A"), ("A [b (c) d", "A"),
    ("(b)", ""), ("", ""), ("A) b", "A) b"), ("(" * 5000 + "a" * 5000, ""),
])  # fmt: skip
def test_the_author_is_the_one_on_the_shelf(author, shown):
    """``authorLine`` in frontend/components/shelf/spine.ts."""
    from app.cards import author_line

    assert author_line(author) == shown


# --- what cannot be drawn ---

def dies(*_args):
    os.abort()


@needs_mongo
@pytest.mark.parametrize("why", ["it ends the process", "it is no page"])
def test_a_page_that_cannot_be_drawn_is_tried_once(monkeypatch, tmp_path, why):
    """It has no picture, the site goes on, and it is not tried again that day: not for the other addresses of the same page either."""

    async def scenario():
        from app import cards

        writer = await _maker("writer")
        bad = "<svg/>" if why == "it is no page" else BLUE_ALL_OVER
        book = await _drawn(writer, "public", bad, RED_ALL_OVER)
        if why == "it ends the process":
            monkeypatch.setattr(cards, "draw", dies)
        sent = _count_drawings(monkeypatch)
        async with await _as(None) as api:
            answers = await asyncio.gather(*(api.get(f"/cards/m/{book.id}{end}") for end in (".png", ".png", "/1.png")))
            assert [(answer.status_code, answer.json()) for answer in answers] == [(422, TOO_HEAVY)] * 3
            assert len(sent) == 1
            monkeypatch.setattr(cards, "draw", draw)
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 422 and len(sent) == 1
            assert (await api.get(f"/cards/m/{book.id}/2.png")).status_code == 200  # the site goes on
            await _draw_page(book.feed_edition_id, 1, BLUE_ALL_OVER + "<g/>")  # drawn anew, it is another page
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 200
            for path in _files():  # a day later
                os.utime(path, (time.time() - 25 * 3600,) * 2)
            await _draw_page(book.feed_edition_id, 1, bad)
            sent.clear()
            await api.get(f"/cards/m/{book.id}.png")
            assert len(sent) == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_is_not_blamed_when_the_system_ends_the_process(monkeypatch, tmp_path):
    """The kernel does that when the server is short of memory. The page may be the lightest of all."""

    async def scenario():
        from app import cards

        book = await _drawn(await _maker("writer"))
        monkeypatch.setattr(cards, "draw", ended_by_the_system)
        async with await _as(None) as api:
            answer = await api.get(f"/cards/m/{book.id}.png")
            assert (answer.status_code, answer.headers["retry-after"]) == (503, "10") and not _files()
            monkeypatch.setattr(cards, "draw", draw)
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


def never_done(*_args):
    time.sleep(3600)


class _Slow:
    """The next drawings take too long, until ``over``. ``sent``: what went to the process of the cards."""

    def __init__(self, monkeypatch) -> None:
        from app import cards

        self._patch, self._cards, self.sent = monkeypatch, cards, _count_drawings(monkeypatch)

    def begin(self) -> None:
        self._patch.setattr(self._cards, "LIMIT_S", 0.3)
        self._patch.setattr(self._cards, "draw", never_done)

    def over(self) -> None:
        self._patch.setattr(self._cards, "LIMIT_S", 10)
        self._patch.setattr(self._cards, "draw", draw)


def _minutes_later(minutes: float) -> None:
    for path in _files():
        at = path.stat().st_mtime - minutes * 60
        os.utime(path, (at, at))


@needs_mongo
def test_a_page_that_was_too_slow_is_tried_again_after_minutes(monkeypatch, tmp_path):
    """The server had much to do, and that says nothing for the page: the picture is not gone for a day."""

    async def scenario():
        book = await _drawn(await _maker("writer"))
        slow = _Slow(monkeypatch)
        slow.begin()
        async with await _as(None) as api:
            answers = await asyncio.gather(*(api.get(f"/cards/m/{book.id}{end}") for end in (".png", ".png", "/1.png")))
            assert [(answer.status_code, "retry-after" in answer.headers) for answer in answers] == [(503, True)] * 3
            slow.over()
            assert len(slow.sent) == 1
            assert (await api.get(f"/cards/m/{book.id}/2.png")).status_code == 200
            _minutes_later(4)
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 503 and len(slow.sent) == 2
            _minutes_later(1.1)
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 200
            assert {path.suffix for path in _files()} == {".png"}  # and nothing is held against it any more

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_that_is_slow_for_ever_is_tried_less_and_less(monkeypatch, tmp_path):
    """Each time it is too slow it waits twice as long, a day at the most: nine tries on the first day, one on each day after it."""

    async def scenario():
        book = await _drawn(await _maker("writer"))
        slow = _Slow(monkeypatch)
        slow.begin()
        async with await _as(None) as api:
            for tries, minutes in enumerate((5, 10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440), 1):
                assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 503 and len(slow.sent) == tries
                _minutes_later(minutes - 0.5)
                assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 503 and len(slow.sent) == tries
                _minutes_later(1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_three_slow_pages_close_their_manga_for_minutes_only(monkeypatch, tmp_path):
    """So a manga that has nothing but slow pages takes half a minute of every five, and the others have the rest."""

    async def scenario():
        writer = await _maker("writer")
        pages = [f'<rect width="{n}" height="9"/>' for n in range(1, 9)]
        book, other = await _drawn(writer, "public", *pages), await _drawn(writer)
        slow = _Slow(monkeypatch)

        async def ask(api, *numbers) -> list[int]:
            return [answer.status_code for answer in await asyncio.gather(*(api.get(f"/cards/m/{book.id}/{n}.png") for n in numbers))]

        slow.begin()
        async with await _as(None) as api:
            assert await ask(api, *range(1, 8)) == [503] * 7
            assert len(slow.sent) == 3  # who waited in the line behind them is not tried either
            slow.over()
            assert await ask(api, 8) == [503] and (await api.get(f"/cards/m/{other.id}.png")).status_code == 200
            _minutes_later(5.1)
            assert await ask(api, *range(1, 9)) == [200] * 8
            # slow again and again: the three wait for hours, and the rest of the manga does not wait with them
            for n in (1, 2, 3):
                await _draw_page(book.feed_edition_id, n, f'<rect width="{n}" height="8"/>')
            slow.begin()
            for minutes in (5.1, 10.1, 20.1, 0):
                assert await ask(api, 1, 2, 3) == [503] * 3
                _minutes_later(minutes)
            slow.over()
            await _draw_page(book.feed_edition_id, 8, '<rect width="8" height="8"/>')
            _minutes_later(5.1)
            assert await ask(api, 1, 8) == [503, 200]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_art_that_takes_years_is_ended(monkeypatch, tmp_path):
    async def scenario():
        from app import cards

        book = await _drawn(await _maker("writer"), "public", _nested_patterns(), RED_ALL_OVER)
        monkeypatch.setattr(cards, "LIMIT_S", 1.5)
        async with await _as(None) as api:
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 503
            monkeypatch.setattr(cards, "LIMIT_S", 10)
            assert (await api.get(f"/cards/m/{book.id}/2.png")).status_code == 200  # the site goes on

    _run(monkeypatch, tmp_path, scenario)


def hangs_up_and_stays():
    os.closerange(3, 256)
    time.sleep(30)


def test_only_what_another_ended_is_said_to_be_ended_by_another():
    """A crash that takes long to end is ended from here: that says nothing for the page."""

    async def scenario():
        for function, another in ((ended_by_the_system, True), (dies, False), (hangs_up_and_stays, False)):
            with pytest.raises(PdfProcessDied) as error:
                await in_card_process(function, limit_s=20)
            assert isinstance(error.value, PdfProcessKilled) == another, function

    asyncio.run(scenario())


def _nested_patterns(levels: int = 8) -> str:
    """Each pattern draws the one under it ten times over the whole page: years of work, and next to no memory."""
    size = 'width="1000" height="1500"'
    out = '<pattern id="p0" width="2" height="2" patternUnits="userSpaceOnUse"><rect width="1" height="1"/></pattern>'
    for n in range(levels):
        ten = f'<rect {size} fill="url(#p{n})"/>' * 10
        out += f'<pattern id="p{n + 1}" {size} patternUnits="userSpaceOnUse">{ten}</pattern>'
    return f'{out}<rect {size} fill="url(#p{levels})"/>'


@needs_mongo
def test_a_full_line_says_come_again(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book = await _drawn(writer)
        ahead = asyncio.create_task(in_card_process(wait_for, tmp_path / "started", tmp_path / "go", limit_s=20))
        await there(tmp_path / "started")
        waiting = [asyncio.create_task(card_child_pid()) for _ in range(CARDS.waiting)]
        await asyncio.sleep(0)
        async with await _as(None) as api:
            answer = await api.get(f"/cards/m/{book.id}.png")
            assert (answer.status_code, answer.headers["retry-after"]) == (503, "10")
            assert "cache-control" not in answer.headers
            (tmp_path / "go").touch()
            await asyncio.gather(ahead, *waiting)
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 200  # the page is not blamed for it

    _run(monkeypatch, tmp_path, scenario)


class _Line:
    """In place of the process of the cards: each page waits until it is let go."""

    def __init__(self, monkeypatch) -> None:
        from app import cards

        self.loaded, self.sent, self.go = 0, 0, asyncio.Event()
        rows = cards.EditionPage.get_motor_collection()
        line = self

        class Rows:
            def __getattr__(self, name):
                return getattr(rows, name)

            def find_one(self, what, fields):
                line.loaded += "svg" in fields
                return rows.find_one(what, fields)

        async def in_line(function, *args, limit_s):
            self.sent += 1
            await self.go.wait()
            return await in_card_process(function, *args, limit_s=limit_s)

        monkeypatch.setattr(cards.EditionPage, "get_motor_collection", Rows)
        monkeypatch.setattr(cards, "in_card_process", in_line)


async def _until(true) -> None:
    async with asyncio.timeout(10):
        while not true():
            await asyncio.sleep(0.01)


@needs_mongo
def test_no_page_is_loaded_for_a_request_that_waits_or_is_refused(monkeypatch, tmp_path):
    """The art of a page can have some MB. One is drawn, ten wait, and all others hear at once that they do."""

    async def scenario():
        pages = [f'<rect width="{n}" height="9"/>' for n in range(1, 16)]
        book = await _drawn(await _maker("writer"), "public", *pages)
        line = _Line(monkeypatch)
        async with await _as(None) as api:
            asked = [asyncio.create_task(api.get(f"/cards/m/{book.id}/{n}.png")) for n in range(1, 16)]
            await _until(lambda: sum(one.done() for one in asked) == 4)
            assert (line.loaded, line.sent) == (1, 1)
            line.go.set()
            answers = await asyncio.gather(*asked)
            assert sorted(answer.status_code for answer in answers) == [200] * 11 + [503] * 4 and line.loaded == 11
            again = [await api.get(f"/cards/m/{book.id}/{n}.png") for n in range(1, 16)]
            assert {answer.status_code for answer in again} == {200} and line.loaded == 15

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_nothing_is_drawn_for_a_browser_that_hung_up_while_it_waited(monkeypatch, tmp_path):
    """The web server does not end its request: it is asked when the turn comes."""

    async def scenario():
        from app import cards
        from app.main import app

        book = await _drawn(await _maker("writer"))
        line, said = _Line(monkeypatch), []

        async def left():
            return {"type": "http.disconnect"}

        async def answer(message):
            said.append(message)

        path = f"/cards/m/{book.id}/2.png"
        scope = {
            "type": "http", "http_version": "1.1", "method": "GET", "scheme": "http", "path": path, "raw_path": path.encode(),
            "query_string": b"", "root_path": "", "client": None, "server": ("api", 80), "headers": [(b"host", b"api")],
        }  # fmt: skip
        async with await _as(None) as api:
            stays = asyncio.create_task(api.get(f"/cards/m/{book.id}.png"))
            await _until(lambda: line.sent == 1)
            gone_one = asyncio.create_task(app(scope, left, answer))
            await _until(lambda: cards._in_line == 2)
            line.go.set()
            await gone_one
            assert (await stays).status_code == 200 and said[0]["status"] == 503
            assert (line.loaded, line.sent, cards._in_line) == (1, 1, 0)
            assert (await api.get(path)).status_code == 200  # the page is not blamed for it

    _run(monkeypatch, tmp_path, scenario)


# --- the folder ---


@needs_mongo
def test_the_folder_has_a_limit(monkeypatch, tmp_path):
    """The oldest go first, over all books. What an ended process left half written goes too, and a mark when it is over."""

    async def scenario():
        from app import cards

        writer = await _maker("writer")
        books = [await _drawn(writer) for _ in range(3)]
        async with await _as(None) as api:
            for age, (book, end) in enumerate(itertools.product(books[:2], (".png", "/2.png"))):
                before = set(_files())
                assert (await api.get(f"/cards/m/{book.id}{end}")).status_code == 200
                [new] = set(_files()) - before
                os.utime(new, (1000 - age,) * 2)  # the first of them is the youngest
            half = _files()[0].with_name("left.part")
            half.write_bytes(b"x")
            os.utime(half, (1, 1))
            by_age = sorted(_files(), key=lambda path: path.stat().st_mtime)
            sizes = sum(path.stat().st_size for path in _files())
            marks = {(hours, kind): half.with_name(f"{hours}.{kind}") for hours, kind in ((23, "heavy"), (25, "heavy"), (47, "slow"), (49, "slow"))}
            for (hours, _), mark in marks.items():
                mark.touch()
                os.utime(mark, (time.time() - hours * 3600,) * 2)
            monkeypatch.setattr(cards, "MAX_FOLDER_BYTES", sizes + 5)
            assert (await api.get(f"/cards/m/{books[2].id}.png")).status_code == 200
            assert sum(path.stat().st_size for path in _files()) <= sizes + 5
            assert not by_age[0].exists() and not by_age[1].exists() and by_age[-1].exists()
            assert [when for when, mark in marks.items() if mark.exists()] == [(23, "heavy"), (47, "slow")]
            kept = _files()
            monkeypatch.setattr(cards, "MAX_FOLDER_BYTES", 10)  # smaller than one picture: it is drawn, and nothing goes for it
            assert (await api.get(f"/cards/m/{books[2].id}/2.png")).status_code == 200 and _files() == kept

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_half_a_file_is_never_served(monkeypatch, tmp_path):
    async def scenario():
        from app import cards

        book = await _drawn(await _maker("writer"))
        moved = []

        def fails(source, target):
            moved.append((Path(source), Path(target)))
            assert Path(source).read_bytes().startswith(b"\x89PNG") and not Path(target).exists()
            raise OSError("the disk is full")

        async with await _as(None) as api:
            with monkeypatch.context() as patch:
                patch.setattr(cards.os, "replace", fails)
                answer = await api.get(f"/cards/m/{book.id}.png")
                assert answer.status_code == 200 and len(moved) == 1  # it is drawn, and not kept
            assert not _files()
            moved[0][0].parent.mkdir(parents=True, exist_ok=True)
            moved[0][0].write_bytes(b"half")  # another process ended while it wrote
            assert (await api.get(f"/cards/m/{book.id}.png")).content == answer.content

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_full_disk_keeps_no_picture(monkeypatch, tmp_path):
    async def scenario():
        book = await _drawn(await _maker("writer"))
        async with await _as(None) as api:
            assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 200
        assert not _files()

    _run(monkeypatch, tmp_path, scenario, MIN_FREE_DISK_GB="1000000")


@needs_mongo
@pytest.mark.parametrize("processed", [False, True])
def test_nothing_is_kept_of_a_book_that_is_gone(monkeypatch, tmp_path, processed):
    async def scenario():
        from app import cards
        from app.deletion import let_go

        writer = await _maker("writer")

        async def one():
            if not processed:
                return await _drawn(writer)
            book, edition = (await _processed_book(writer))[:2]
            await _draw_page(str(edition.id), 1, RED_ALL_OVER)
            await book.set({"feed_edition_id": str(edition.id), "feed_at": NOW, "visibility": "public"})
            return book

        first, second, stays = await one(), await one(), await _drawn(writer)
        async with await _as(None) as api:
            for book in (first, stays):
                assert (await api.get(f"/cards/m/{book.id}.png")).status_code == 200
            assert len(_files()) == 2
            assert await let_go(first) == ("kept" if processed else "deleted")
            [left] = _files()
            assert left.parent.name == str(stays.id)

            async def meanwhile(function, *args, limit_s):
                png = await in_card_process(function, *args, limit_s=limit_s)
                await let_go(second)
                return png

            monkeypatch.setattr(cards, "in_card_process", meanwhile)
            assert (await api.get(f"/cards/m/{second.id}.png")).status_code == 404
            assert _files() == [left]

    _run(monkeypatch, tmp_path, scenario)
