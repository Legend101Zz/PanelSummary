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
import json
import logging
import os
import re
import signal
import socket
import time
from pathlib import Path

import pytest

from app import pdf_process
from app.card_child import FONTS, NotDrawable, _card, draw, parts_of
from app.pdf_process import CARDS, PdfBusy, PdfTooHeavy, in_card_process, in_pdf_process
from test_pdf_process import LINUX, gone, keep, never_ends, new_line, there, wait_for


@pytest.fixture(autouse=True)
def _lines_of_their_own(monkeypatch):
    """Each test begins as a new process does, and leaves no child behind."""
    new_line(monkeypatch)
    monkeypatch.setattr(pdf_process, "_CARD_LINE", pdf_process._Line(CARDS))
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
def card(svg: str = page_of(""), title="Four Tales", author="Andersen", handle="sample", page=None, pages=18) -> bytes:
    return draw(svg, title, author, handle, page, pages)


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
    assert picture.at(15, 300) == (77, 184, 122) and picture.at(475, 300) == (23, 20, 15)  # the strip, and the page's shadow


def test_a_page_cannot_leave_its_place():
    beyond = Picture(card(page_of('<rect x="-9000" y="-9000" width="20000" height="20000" fill="#f00"/>')))
    assert beyond.at(*MIDDLE) == RED and all(beyond.area(*box) == Picture(card()).area(*box) for box in AROUND_THE_PAGE)
    moved = f'<g transform="translate(1500 0) scale(3)">{RED_ALL_OVER}</g><text x="1400" y="700" font-size="300" fill="#f00">HERE</text>'
    assert card(page_of(moved)) == card()


@pytest.mark.parametrize("kind", ["pattern", "linearGradient", "g"])
def test_a_page_cannot_paint_our_own_part(kind):
    """What we draw ourselves is found by a name, and a page may use the same one."""
    size = 'width="1000" height="1500" patternUnits="userSpaceOnUse"'
    for name in re.findall(r' id="([^"]+)"', _card("", "Four Tales", "Andersen", "sample", None, 18)):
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
            await in_card_process(draw, sample_pages()[page - 1], "Four Tales", "Andersen", "sample", page, 18, limit_s=10)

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
    begun = time.monotonic()
    with pytest.raises(NotDrawable):
        card(svg)
    assert time.monotonic() - begun < 1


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
