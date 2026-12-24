"""Draws the picture that a chat app shows beside a shared link: the page, and what the manga is called beside it.

It runs in the process of the cards (``pdf_process.in_card_process``), because the page and the texts come from members. It
imports nothing of the app, and ``app/cards.py`` takes only names from it: what is heavy is loaded in the functions.

Of the page only the elements are taken that a page is drawn with (``_PARTS``); everything else is left out with all that is in it.
So is an attribute that names anything but a part of the page. So nothing is left that could name a file or an address: the drawing
library would open a file that an ``<image>`` names. A page is taken apart by an XML parser and written anew, so that no spelling of
an element gets around that. The page stands in a frame that cuts off what is beyond it, and under our own texts.

A text is set in the first of a few fonts that has all its letters, and its signs of money and of maths: ₹ is in the last one only. When
none has them all it is not shown at all: without one of them it would be another name, and the chat app writes the title beside the
picture anyway. Only other signs (an emoji) are left out of a text that is shown. One that is too long ends with "…".
"""

from __future__ import annotations

import functools
import math
import re
import unicodedata
from pathlib import Path
from typing import Any, Iterable, NamedTuple, Optional
from xml.parsers import expat
from xml.sax.saxutils import escape, quoteattr

FONTS = Path(__file__).with_name("card_fonts")

WIDTH, HEIGHT = 1200, 630
PAGE_WIDTH, PAGE_HEIGHT = 1000, 1500  # of every page (packages/manga-render)

_SVG = "http://www.w3.org/2000/svg"
_XLINK_HREF = "http://www.w3.org/1999/xlink href"
_PARTS = frozenset(
    "circle clipPath defs ellipse g line linearGradient path pattern polygon polyline radialGradient rect stop text tspan use".split()
)
_NOT_TAKEN = frozenset({"class", "filter", "style"})  # a page has none of them; the last two can ask for a filter without an element
_ELSEWHERE = re.compile(r"url\((?!#)|\\", re.IGNORECASE)  # a page has no backslash, and with one "url(" can be written in other ways
_RAYS = "card-rays"  # the only thing of ours that is found by a name: no part of a page may have it
_DEEPEST = 100  # elements in each other: a page has 9, and the drawing library crashes at a few hundred


class NotDrawable(ValueError):
    """This is no page of ours, and never will be."""


class Face(NamedTuple):
    file: str
    family: str
    weight: int = 400


TITLE = Face("DelaGothicOne-Regular.ttf", "Dela Gothic One")
WORDS = Face("ZenKakuGothicNew-Bold.ttf", "Zen Kaku Gothic New", 700)
NUMBER = Face("Anton-Regular.ttf", "Anton")


def draw(svg: str, title: str, author: str, handle: str, page: Optional[int], pages: int, spine: str) -> bytes:
    """The PNG. ``page``: which one of the ``pages`` is shared; None: the whole manga. ``spine``: one of ``SPINES``. Raises
    ``NotDrawable``, and whatever the drawing library raises: ``ValueError`` when it does not like the page."""
    import resvg_py

    return resvg_py.svg_to_bytes(
        svg_string=_card(parts_of(svg), title, author, handle, page, pages, spine),
        width=WIDTH,
        height=HEIGHT,
        skip_system_fonts=True,
        font_files=[str(path) for path in FONTS.glob("*.ttf")],
        **dict.fromkeys(("font_family", "serif_family", "sans_serif_family", "cursive_family", "fantasy_family", "monospace_family"), "Comic Neue"),
    )


# --- the page ---


def parts_of(svg: str) -> str:
    """What is inside the ``<svg>`` of the page, written anew with nothing but ``_PARTS``."""
    out: list[str] = []
    around: list[Optional[str]] = []  # the elements that are open here; None: one that is left out, or is in such a one

    def start(name: str, attributes: dict[str, str]) -> None:
        space, _, part = name.rpartition(" ")
        if not around:
            if (space, part) != (_SVG, "svg"):
                raise NotDrawable("it is no SVG")
            around.append("svg")
        elif len(around) >= _DEEPEST:
            raise NotDrawable("too many elements in each other")
        elif around[-1] is None or space != _SVG or part not in _PARTS:
            around.append(None)
        else:
            around.append(part)
            out.append(f"<{part}{_attributes(attributes)}>")

    def end(_name: str) -> None:
        part = around.pop()
        if part is not None and around:
            out.append(f"</{part}>")

    def letters(text: str) -> None:
        if around[-1] in ("text", "tspan"):
            out.append(escape("".join(" " if one.isspace() else one for one in text if one.isspace() or _any_font_has(one))))

    def doctype(*_: Any) -> None:
        raise NotDrawable("it has a DOCTYPE")  # so that it can name nothing that stands for something else

    parser = expat.ParserCreate(namespace_separator=" ")  # an element is told by what it is, whatever its prefix
    parser.buffer_text = True
    parser.StartElementHandler, parser.EndElementHandler = start, end
    parser.CharacterDataHandler, parser.StartDoctypeDeclHandler = letters, doctype
    try:
        parser.Parse(svg, True)
    except expat.ExpatError as error:
        raise NotDrawable(f"it is no XML: {error}") from None
    return "".join(out)


def _attributes(given: dict[str, str]) -> str:
    taken = {name: value for name, value in given.items() if " " not in name and name not in _NOT_TAKEN}
    if _XLINK_HREF in given:
        taken.setdefault("href", given[_XLINK_HREF])
    if not taken.get("href", "#").startswith("#"):
        del taken["href"]
    taken = {name: value for name, value in taken.items() if not _ELSEWHERE.search(value)}
    if taken.get("id") == _RAYS:
        del taken["id"]
    if "font-family" in taken:  # the names that the site gives its fonts, and the names that these have themselves
        taken["font-family"] = "Bangers" if "Bangers" in taken["font-family"] else "Comic Neue"
    return "".join(f" {name}={quoteattr(value)}" for name, value in taken.items())


# --- letters ---


@functools.lru_cache(maxsize=None)
def _font(file: str) -> Any:
    import fitz

    return fitz.Font(fontfile=str(FONTS / file))


@functools.lru_cache(maxsize=10_000)
def _any_font_has(letter: str) -> bool:
    return unicodedata.category(letter)[0] != "C" and any(_font(path.name).has_glyph(ord(letter)) for path in FONTS.glob("*.ttf"))


_LONGEST = 600  # letters of a text that are looked at: there is no room for half as many


def _shown(text: str, *faces: Face) -> tuple[str, Face]:
    """The text as it can be drawn, and the first of the faces that has all its letters. Nothing, when none has them all."""
    text = unicodedata.normalize("NFC", text[:_LONGEST])
    for face in faces:
        shown = []
        for one in text:
            kind = unicodedata.category(one)
            if one.isspace():
                shown.append(" ")
            elif kind[0] != "C" and _font(face.file).has_glyph(ord(one)):
                shown.append(one)
            elif (kind[0] in "LMN" or kind in ("Sc", "Sm")) and not _of_an_emoji(one):
                break
        else:
            return " ".join("".join(shown).split()), face
    return "", faces[0]


def _of_an_emoji(mark: str) -> bool:
    """A mark that says how the one before it is drawn, or puts a key around it."""
    return "\ufe00" <= mark <= "\ufe0f" or mark == "\u20e3"


def _width(text: str, face: Face, size: float, spacing: float) -> float:
    return _font(face.file).text_length(text, size) + spacing * size * len(text)


# --- lines ---

_ENDS = "、。，．！？：；）」』】》〉・ー…"  # a line does not begin with one of these


def _pieces(text: str) -> list[str]:
    """The text cut where a line may end: after a space, and beside a letter of a script that is written without spaces."""

    def wide(letter: str) -> bool:
        return unicodedata.east_asian_width(letter) in "WF"

    pieces: list[str] = []
    for letter in text:
        before = pieces[-1][-1] if pieces else " "
        if before == " " or (letter not in _ENDS and letter != " " and (wide(letter) or wide(before))):
            pieces.append(letter)
        else:
            pieces[-1] += letter
    return pieces


def _lines(pieces: Iterable[str], face: Face, size: float, spacing: float, width: float) -> Optional[list[str]]:
    """None: one of the pieces is wider than a line."""
    lines = [""]
    for piece in pieces:
        if _width((lines[-1] + piece).rstrip(), face, size, spacing) <= width:
            lines[-1] += piece
        elif _width(piece.rstrip(), face, size, spacing) <= width:
            lines.append(piece)
        else:
            return None
    return [line.rstrip() for line in lines]


def _cut(lines: list[str], most: int, face: Face, size: float, spacing: float, width: float) -> list[str]:
    if len(lines) <= most:
        return lines
    last = lines[most - 1]
    while _width(f"{last}…", face, size, spacing) > width:
        last = last[:-1]
    return [*lines[: most - 1], f"{last.rstrip()}…"]


# --- the picture ---

_INK, _PAPER, _CARD, _ORANGE = "#17140F", "#F4EFE3", "#FBF8F1", "#F26B1D"
# The covers of the books in the app (--app-spine-... in frontend/app/tokens.css), in the order of ``spine_colour`` in cards.py.
SPINES = {"green": "#4DB87A", "sky": "#5BB8EA", "sun": "#F2C849", "ink": "#1B1813", "cream": "#EFE4C8"}
_LEFT, _TOP, _ROOM, _GAP = 540, 64, 600, 18  # where the texts stand, how wide they may be, and what is between two of them
_MARK_TOP = 502
_TITLE_SPACING, _TITLE_LINE = 0.005, 0.98
_SMALLEST = 44


def _text(x: float, y: float, text: str, face: Face, size: float, spacing: float = 0, colour: str = _INK) -> str:
    """``y``: where the letters stand."""
    return (
        f'<text x="{x:.1f}" y="{y:.1f}" font-family="{face.family}" font-weight="{face.weight}" font-size="{size}" '
        f'letter-spacing="{spacing * size:.2f}" fill="{colour}">{escape(text)}</text>'
    )


def _card(parts: str, title: str, author: str, handle: str, page: Optional[int], pages: int, spine: str) -> str:
    return (
        f'<svg xmlns="{_SVG}" width="{WIDTH}" height="{HEIGHT}"><rect width="{WIDTH}" height="{HEIGHT}" fill="{_PAPER}"/>{_burst()}'
        f'<rect width="35" height="{HEIGHT}" fill="{SPINES[spine]}"/><rect x="35" width="5" height="{HEIGHT}" fill="{_INK}"/>'
        '<g transform="rotate(-2 279.5 315)">'
        f'<rect x="104" y="46" width="375" height="562" fill="{_INK}"/><rect x="92" y="34" width="375" height="562" fill="{_INK}"/>'
        '<rect x="97" y="39" width="365" height="552" fill="#FBF9F4"/>'
        f'<svg x="97" y="39" width="365" height="552" viewBox="0 0 {PAGE_WIDTH} {PAGE_HEIGHT}" preserveAspectRatio="none">{parts}</svg></g>'
        f"{_words(title, author, handle, page, pages)}{_mark()}</svg>"
    )


def _burst() -> str:
    """Rays around the page that come out of the paper."""
    rays = []
    for turn in range(-90, 270, 6):
        ends = [(300 + 1500 * math.cos(math.radians(at)), 315 + 1500 * math.sin(math.radians(at))) for at in (turn, turn + 1.4)]
        rays.append("M300 315" + "".join(f"L{x:.1f} {y:.1f}" for x, y in ends) + "Z")
    return (
        f'<radialGradient id="{_RAYS}" gradientUnits="userSpaceOnUse" cx="300" cy="315" r="950"><stop offset=".4" stop-color="{_INK}" '
        f'stop-opacity="0"/><stop offset=".78" stop-color="{_INK}" stop-opacity=".13"/></radialGradient>'
        f'<path fill="url(#{_RAYS})" d="{"".join(rays)}"/>'
    )


def _words(title: str, author: str, handle: str, page: Optional[int], pages: int) -> str:
    """From the top down, each under the one before it. The title is as large as it can be with all of it there."""
    said = f"PAGE {page} OF {pages}" if page else f"MANGA · {pages} {'PAGE' if pages == 1 else 'PAGES'}"
    out = [
        f'<rect x="{_LEFT}" y="{_TOP}" width="{36 + _width(said, WORDS, 28, 0.12):.1f}" height="52" fill="{_INK}"/>',
        _text(_LEFT + 18, _TOP + 39, said, WORDS, 28, 0.12, _PAPER),
    ]
    top = _TOP + 52 + _GAP
    people = _people(author, handle)
    title, face = _shown(title, TITLE, NUMBER)
    if title:
        under_it = _GAP + len(people) * 42 + (_GAP + 64 if page else 0)
        size, lines = _title(title, face, 100 if page else 112, _MARK_TOP - _GAP - under_it - top)
        for line in lines:
            out.append(_text(_LEFT, top + 0.926 * size, line, face, size, _TITLE_SPACING))
            top += _TITLE_LINE * size
        top += _GAP
    if page:
        out.append(_text(_LEFT, top + 59, f"Page {page}", NUMBER, 64, 0.02))
        top += 64 + _GAP
    for line, face in people:
        out.append(_text(_LEFT, top + 35, line, face, 32))
        top += 42
    return "".join(out)


def _title(title: str, face: Face, largest: int, height: float) -> tuple[int, list[str]]:
    pieces, fits = _pieces(title), functools.partial(_lines, face=face, spacing=_TITLE_SPACING, width=_ROOM)
    for size in range(largest, _SMALLEST - 1, -4):
        lines = fits(pieces, size=size)
        if lines is not None and len(lines) * _TITLE_LINE * size <= height:
            return size, lines
    lines = fits(pieces, size=_SMALLEST) or fits(title, size=_SMALLEST) or []  # a word longer than a line ends anywhere
    return _SMALLEST, _cut(lines, int(height / (_TITLE_LINE * _SMALLEST)), face, _SMALLEST, _TITLE_SPACING, _ROOM)


def _people(author: str, handle: str) -> list[tuple[str, Face]]:
    """Who wrote the book and who made the manga, on one line, or on one each."""
    made = f"made by @{_shown(handle, WORDS)[0]}"
    author, face = _shown(author, WORDS, TITLE, NUMBER)
    if not author:
        return [(made, WORDS)]
    if _width(f"by {author} · {made}", face, 32, 0) <= _ROOM:
        return [(f"by {author} · {made}", face)]
    lines = _lines(f"by {author}", face, 32, 0, _ROOM) or []
    return [(_cut(lines, 1, face, 32, 0, _ROOM)[0], face), (made, WORDS)]


def _mark() -> str:
    """The site's mark and its name, at the bottom. The measures are those of the design, as a browser draws it."""
    left, size, panel = _LEFT + 88, 40, 201.1
    return (
        f'<g transform="translate({_LEFT} {_MARK_TOP}) scale(1.8)"><rect width="40" height="40" rx="6" fill="{_INK}"/>'
        f'<path d="M5 5H21.5L18 19H5Z" fill="{_ORANGE}"/><path d="M24.5 5H35V19H21ZM5 22H35V35H5Z" fill="{_CARD}"/>'
        f'<path d="M9 26.5h12M9 30.5h18" stroke="{_INK}" stroke-width="2" stroke-linecap="round" fill="none"/></g>'
        f'<g transform="rotate(-4 {left + panel / 2} 538)"><rect x="{left}" y="511.5" width="{panel}" height="53" fill="{_INK}"/>'
        f'{_text(left + 14, 557, "PANEL", TITLE, size, _TITLE_SPACING, _PAPER)}</g>'
        f'{_text(left + panel + 7, 555.5, "SUMMARY", TITLE, size, _TITLE_SPACING)}'
    )
