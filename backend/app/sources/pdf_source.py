"""Parse a born-digital PDF into sections and page-true source units.

This replaces the Docling/PyMuPDF-heuristic parser for the manga path.
Design rules:
- Page numbers are real 1-based PDF page numbers, never inferred.
- Sections come from the PDF outline when it has one, otherwise from
  headings detected by font size (a line clearly larger than body text).
- Units are bounded (about 250-700 words), split on paragraph boundaries,
  and each records the pages it spans. Units are what the harness cites.
- A PDF with no extractable text raises ``NoTextError`` — it is never
  silently turned into an empty book.
- What a PDF says about itself has a limit: it goes out with every list of books.
- What a PDF hides counts for nothing: a title or an author from its data is taken only when a page shows it, and so is the
  name of a file from its outline.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from collections import Counter
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Optional

import fitz  # PyMuPDF

PARSER_NAME = "pymupdf-sections.v2"
UNIT_TARGET_WORDS = 450
UNIT_MAX_WORDS = 700
UNIT_MIN_WORDS = 120
LETTERS_OF_A_WORD = 12  # at the most, spaces too: see _counted
MAX_PAGES = 3000
MAX_SECTIONS = 1000
MAX_NAME = 300  # letters in the title and in the author
MAX_SECTION_TITLE = 200
# The data of a PDF can name the computer's user as its author and a file as its title, and no page shows that. So what it
# says counts only when the words stand side by side on one of the first pages, where a book names itself: in 158 books and
# papers, every title and author that stood on any page stood on one of the first 15. A single word proves little in the
# middle of a text ("Rose", "Report"): it has to be a line of its own.
NAMING_PAGES = 15


class NoTextError(ValueError):
    """The PDF has no extractable text (for example a scanned book)."""


class LockedPdfError(ValueError):
    """The PDF opens only with a password."""


class TooManyPagesError(ValueError):
    """The PDF has, or says it has, more than ``MAX_PAGES`` pages."""


@dataclass
class Paragraph:
    text: str
    page: int


@dataclass
class SourceUnit:
    id: str
    section_id: str
    page_start: int
    page_end: int
    word_count: int
    text: str


@dataclass
class Section:
    id: str
    title: str
    page_start: int
    page_end: int
    word_count: int
    unit_ids: list[str] = field(default_factory=list)


@dataclass
class ParsedSource:
    parser: str
    page_count: int
    title: str
    author: str
    sections: list[Section]
    units: list[SourceUnit]
    word_count: int
    content_hash: str

    def to_dict(self) -> dict:
        return asdict(self)


_WS = re.compile(r"\s+")
_HYPHEN_BREAK = re.compile(r"(\w)-\n(\w)")
# Typeset PDFs carry Latin ligatures (U+FB00-FB06: ff, fi, fl, ffi, ffl, long st, st).
# They must become plain letters: the lettering fonts have no glyphs for them, and
# verbatim quote checks compare page text against this source text.
_LIGATURES = re.compile("[\ufb00-\ufb06]")
# The name of a file, also with the number of a page behind it, or a path: programs that join or print PDFs write those into
# the outline.
_FILE = re.compile(
    r"^(?:file:|[a-z]:[\\/]|\\\\|~?/\S|microsoft (?:office )?(?:word|excel|powerpoint|publisher|visio) [-\u2013] )"
    r"|\.(?:pdf|docx?|docm|odt|ods|odp|rtf|txt|md|tex|dvi|e?ps|xps|indd|idml|qxd|pages|numbers|key|pptx?|ppsx?|xlsx?|xlsm|csv|html?"
    r"|epub|mobi|wpd|jpe?g|png|gif|tiff?|bmp|heic|webp|svg|psd)(?:[\W\d_]|(?:pages?|pp|pg|p)(?![^\W\d_]))*$",
    re.IGNORECASE,
)
_SUBTITLE = re.compile(r"\s*:|\s+[-\u2013]\s+")


def _clean(text: str) -> str:
    text = _HYPHEN_BREAK.sub(r"\1\2", text)
    text = _LIGATURES.sub(lambda m: unicodedata.normalize("NFKC", m.group()), text)
    return _WS.sub(" ", text).strip()


def _storable(text: str) -> str:
    """A PDF can hold half of a character that takes two places (an emoji cut in two). No database stores that."""
    return text.encode("utf-8", "replace").decode()


def _at_most(limit: int, text: str) -> str:
    """The text, cut at the end of its last whole word when it is too long, or inside a word that is too long itself."""
    text = _storable(text)
    if len(text) <= limit:
        return text
    whole_words = re.match(r"(.*)\s", text[: limit + 1], re.DOTALL)
    return whole_words[1].rstrip() if whole_words else text[:limit]


def _bare(text: str) -> str:
    """The text, line by line, without what two spellings of one name may differ in: capitals, accents, ligatures and
    other forms of a letter, punctuation, spaces."""
    text = unicodedata.normalize("NFKD", text).casefold()
    kept = (c if c == "\n" or unicodedata.category(c)[0] in "LMN" else " " for c in text if not unicodedata.combining(c))
    return "\n".join(" ".join(line.split()) for line in "".join(kept).split("\n"))


def _stands(name: str, pages: list[str]) -> bool:
    """Whether one of these pages (as ``_bare`` gives them) shows the name: see ``NAMING_PAGES``. Any two of its letters may
    have a space or the end of a line between them ("J. R." and "JR", a word that is parted), but it begins and ends with
    a word."""
    words = _bare(name).split()
    letters = r"\s*".join(map(re.escape, "".join(words)))
    shown = re.compile(rf"(?<!\S){letters}(?!\S)" if len(words) > 1 else rf"^{letters}$", re.MULTILINE)
    return bool(words) and any(shown.search(page) for page in pages)


def _title_that_stands(said: str, pages: list[str]) -> str:
    """The whole of it, or what comes before its first colon or dash: many covers show only that."""
    if _stands(said, pages):
        return said
    part = _SUBTITLE.split(said, maxsplit=1)[0]
    # Not "Microsoft Word", nor the letter of a drive: ``match`` looks at how it begins. Nor a number: pages have those.
    is_a_name = not _FILE.match(said) and any(c.isalpha() for c in part)
    return part if is_a_name and _stands(part, pages) else ""


def _authors_that_stand(said: str, pages: list[str]) -> str:
    """The author as the PDF says it when a page shows all of it, also "Example, Jane" as "Jane Example"; else the names in it
    that a page shows."""

    def stands(name: str) -> bool:
        turned = re.fullmatch(r"([^,]+),([^,]+)", name)
        return _stands(name, pages) or (turned is not None and _stands(f"{turned[2]} {turned[1]}", pages))

    if stands(said):
        return said
    names = []
    for one in said.split(";"):
        names += [one] if stands(one) else re.split(r",|&|\band\b", one, flags=re.IGNORECASE)
    names = [name.strip() for name in names if name.strip()]
    standing = [name for name in names if stands(name)]
    return said if standing == names else "; ".join(standing)


def _words(text: str) -> int:
    return len(text.split())


def _counted(text: str) -> int:
    """The words that a limit, a price and a person count: at least one for each 12 letters. A text can have few spaces, as
    Chinese and Japanese do, and the model is paid by the letter. English has 5 to 6 letters for each word."""
    return max(_words(text), len(text) // LETTERS_OF_A_WORD)


def _page_lines(page: fitz.Page) -> list[tuple[str, float, bool]]:
    """Return (text, max_font_size, starts_block) for each line on a page."""
    out: list[tuple[str, float, bool]] = []
    data = page.get_text("dict")
    for block in data.get("blocks", []):
        if block.get("type") != 0:
            continue
        first = True
        for line in block.get("lines", []):
            spans = line.get("spans", [])
            text = _storable("".join(span.get("text", "") for span in spans))
            if not text.strip():
                continue
            size = max((span.get("size", 0.0) for span in spans), default=0.0)
            out.append((text, size, first))
            first = False
        if out:
            # Mark the block boundary with an empty sentinel line.
            out.append(("", 0.0, True))
    return out


def _body_size(doc: fitz.Document) -> float:
    counter: Counter[float] = Counter()
    for page in doc:
        for text, size, _ in _page_lines(page):
            if text:
                counter[round(size, 1)] += len(text)
    if not counter:
        raise NoTextError("The PDF has no extractable text.")
    return counter.most_common(1)[0][0]


def parse_pdf(path: str | Path, said: Optional[dict[str, str]] = None) -> ParsedSource:
    """``said``: a title and an author to judge in place of those in the PDF's data. That is how the names of a book that was
    read by an earlier rule are looked at again (``app.migrate names``)."""
    path = Path(path)
    raw = path.read_bytes()
    doc = fitz.open(stream=raw, filetype="pdf")
    try:
        if doc.needs_pass:  # not for a password that only guards printing or changing
            raise LockedPdfError("This PDF is locked with a password. Upload one without a password.")
        if doc.page_count > MAX_PAGES:
            raise TooManyPagesError(f"This PDF has too many pages. We can read up to {MAX_PAGES:,}.")
        body = _body_size(doc)
        heading_min = body * 1.3
        toc = [(level, _storable(title).strip(), page) for level, title, page in doc.get_toc(simple=True) if level == 1]
        pages_of_files = {page for _, name, page in toc if _FILE.search(name)}

        # Collect paragraphs and heading markers in reading order.
        items: list[tuple[str, str, int]] = []  # (kind, text, page)
        bare_pages: dict[int, str] = {}  # those where a name is looked for
        for page_index, page in enumerate(doc):
            page_no = page_index + 1
            buffer: list[str] = []
            lines = _page_lines(page)
            if page_no <= NAMING_PAGES or page_no in pages_of_files:
                bare_pages[page_no] = _bare("\n".join(text for text, _, _ in lines))
            for text, size, starts_block in lines:
                if text == "" and starts_block:
                    if buffer:
                        items.append(("para", _clean("\n".join(buffer)), page_no))
                        buffer = []
                    continue
                if not toc and size >= heading_min and len(text.strip()) <= 90 and not buffer:
                    items.append(("heading", _clean(text), page_no))
                    continue
                buffer.append(text)
            if buffer:
                items.append(("para", _clean("\n".join(buffer)), page_no))

        naming_pages = [text for page_no, text in bare_pages.items() if page_no <= NAMING_PAGES]

        if toc:
            # The name of a file that its own page does not show is left out. Its section begins there all the same.
            def shown(name: str, page: int) -> bool:
                return not _FILE.search(name) or _stands(_at_most(MAX_NAME, name), [bare_pages.get(page, "")])

            items = _apply_toc(items, [(level, name if shown(name, page) else "", page) for level, name, page in toc])

        # Merge paragraphs that continue across a page break (next starts lowercase).
        merged: list[tuple[str, str, int]] = []
        for kind, text, page_no in items:
            if kind == "heading" and merged and merged[-1][0] == "heading" and merged[-1][2] == page_no:
                # A heading that wraps onto a second line.
                merged[-1] = ("heading", f"{merged[-1][1]} {text}".strip(), page_no)
                continue
            if (
                kind == "para"
                and merged
                and merged[-1][0] == "para"
                and text[:1].islower()
                and merged[-1][2] == page_no - 1
            ):
                prev_kind, prev_text, prev_page = merged[-1]
                merged[-1] = (prev_kind, f"{prev_text} {text}", prev_page)
                continue
            merged.append((kind, text, page_no))

        sections: list[Section] = []
        units: list[SourceUnit] = []
        current_title = "Opening"
        current_paras: list[Paragraph] = []

        def flush() -> None:
            nonlocal current_paras
            words = sum(_words(p.text) for p in current_paras)
            if not current_paras or (not sections and words < UNIT_MIN_WORDS):
                # Title pages and tiny front matter are not a section.
                current_paras = []
                return
            number = len(sections) + 1
            sec_id = f"s{number}"
            section = Section(
                id=sec_id,
                title=_at_most(MAX_SECTION_TITLE, current_title or f"Section {number}"),
                page_start=current_paras[0].page,
                page_end=current_paras[-1].page,
                word_count=0,
            )
            for unit in _split_units(sec_id, current_paras):
                units.append(unit)
                section.unit_ids.append(unit.id)
                section.word_count += unit.word_count
            sections.append(section)
            current_paras = []

        title = ""
        author = ""
        for kind, text, page_no in merged:
            in_the_last_section = len(sections) == MAX_SECTIONS - 1 and current_paras
            if kind == "heading" and not in_the_last_section:
                if page_no == 1 and not title and not sections and (not toc or _stands(text, naming_pages)):
                    title = text  # not a name that only the outline has: that can be the name of a file as well
                flush()
                current_title = text
                continue
            if not text:  # the name of a file, where no more sections are made
                continue
            if page_no == 1 and not sections and _words(text) <= 8:
                if not title:
                    title = text
                elif not author:
                    author = re.sub(r"\s*\(\d{3,4}\)\s*$", "", text)
            current_paras.append(Paragraph(text=text, page=page_no))
        flush()

        if not units:
            raise NoTextError("The PDF has no extractable body text.")

        said = (doc.metadata or {}) if said is None else said
        said_title, said_author = (_at_most(MAX_NAME, (said.get(name) or "").strip()) for name in ("title", "author"))
        return ParsedSource(
            parser=PARSER_NAME,
            page_count=doc.page_count,
            # Empty when no page names one: never what the PDF hides, nor the name it is stored under.
            title=_title_that_stands(said_title, naming_pages) or _at_most(MAX_NAME, title.strip()),
            author=_authors_that_stand(said_author, naming_pages) or _at_most(MAX_NAME, author.strip()),
            sections=sections,
            units=units,
            word_count=sum(u.word_count for u in units),
            content_hash=hashlib.sha256(raw).hexdigest(),
        )
    finally:
        doc.close()


def _apply_toc(items: list[tuple[str, str, int]], toc: list[tuple[int, str, int]]) -> list[tuple[str, str, int]]:
    """Insert outline headings before the first paragraph on each outline page."""
    by_page: dict[int, list[str]] = {}
    for _, title, page in toc:
        by_page.setdefault(page, []).append(title)
    out: list[tuple[str, str, int]] = []
    placed: set[int] = set()
    for kind, text, page_no in items:
        if page_no in by_page and page_no not in placed:
            for title in by_page[page_no]:
                out.append(("heading", title, page_no))
            placed.add(page_no)
            # Drop the paragraph that merely repeats the heading text.
            if _clean(text).lower() in {t.lower() for t in by_page[page_no]}:
                continue
        out.append((kind, text, page_no))
    return out


def _split_units(section_id: str, paras: list[Paragraph]) -> list[SourceUnit]:
    units: list[SourceUnit] = []
    buf: list[Paragraph] = []
    words = 0

    def emit() -> None:
        nonlocal buf, words
        if not buf:
            return
        text = "\n\n".join(p.text for p in buf)
        units.append(
            SourceUnit(
                id=f"{section_id}u{len(units) + 1}",
                section_id=section_id,
                page_start=buf[0].page,
                page_end=buf[-1].page,
                word_count=_counted(text),
                text=text,
            )
        )
        buf, words = [], 0

    for para in paras:
        pw = _words(para.text)
        if buf and words + pw > UNIT_MAX_WORDS:
            emit()
        buf.append(para)
        words += pw
        if words >= UNIT_TARGET_WORDS:
            emit()
    if buf and units and words < UNIT_MIN_WORDS:
        # Fold a short tail into the previous unit instead of a tiny unit.
        last = units.pop()
        tail = "\n\n".join(p.text for p in buf)
        units.append(
            SourceUnit(
                id=last.id,
                section_id=section_id,
                page_start=last.page_start,
                page_end=buf[-1].page,
                word_count=last.word_count + _counted(tail),
                text=f"{last.text}\n\n{tail}",
            )
        )
        buf = []
    emit()
    return units


if __name__ == "__main__":  # pragma: no cover - manual inspection helper
    import json
    import sys

    parsed = parse_pdf(sys.argv[1])
    if len(sys.argv) > 2:
        Path(sys.argv[2]).write_text(json.dumps(parsed.to_dict(), indent=2), encoding="utf-8")
    print(parsed.title, parsed.page_count, "pages", parsed.word_count, "words")
    for s in parsed.sections:
        print(f"  {s.id} {s.title!r} p{s.page_start}-{s.page_end} {s.word_count}w units={len(s.unit_ids)}")
