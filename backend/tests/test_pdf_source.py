"""PDF → sections and page-true source units (app.sources.pdf_source).

Builds small born-digital PDFs with PyMuPDF, so the test needs no fixture files.
"""

from __future__ import annotations

from pathlib import Path

import fitz
import pytest

from app.sources.pdf_source import PARSER_NAME, LockedPdfError, NoTextError, _clean, parse_pdf

BODY = 11
HEADING = 20
LEFT, RIGHT = 72, 523


def _paragraph(marker: str, words: int = 90) -> str:
    """A capitalised paragraph that starts with a unique marker word."""
    filler = "the swallow carried a small gold leaf across the cold city at night".split()
    body = [filler[i % len(filler)] for i in range(words - 1)]
    return f"{marker.capitalize()} " + " ".join(body) + "."


def _write_page(doc: fitz.Document, headings: list[str], paragraphs: list[str]) -> None:
    page = doc.new_page(width=595, height=842)
    y = 90.0
    for heading in headings:
        page.insert_text((LEFT, y), heading, fontsize=HEADING)
        y += HEADING * 1.3
    y += 20
    for text in paragraphs:
        rect = fitz.Rect(LEFT, y, RIGHT, y + 200)
        spare = page.insert_textbox(rect, text, fontsize=BODY)
        assert spare >= 0, "test paragraph does not fit its box"
        y += 200 - spare + 24  # a clear gap, so each paragraph is its own text block


def _book(path: Path) -> Path:
    doc = fitz.open()
    # Page 1: title page (large title line, short author line). Not a section.
    page = doc.new_page(width=595, height=842)
    page.insert_text((LEFT, 200), "The Winter Statue", fontsize=28)
    page.insert_text((LEFT, 260), "Jane Example (1901)", fontsize=BODY)
    # Pages 2-3: chapter one, 7 x 90 words: one unit at the 450-word target, then a 180-word unit.
    _write_page(doc, ["Chapter One"], [_paragraph("alpha"), _paragraph("bravo"), _paragraph("charlie")])
    _write_page(doc, [], [_paragraph("delta"), _paragraph("echo"), _paragraph("foxtrot"), _paragraph("golf")])
    # Pages 4-5: chapter two (one unit), with a heading that wraps onto a second line.
    _write_page(doc, ["Chapter Two: The Long Road Home", "Through the Winter Forest"], [_paragraph("hotel"), _paragraph("india")])
    _write_page(doc, [], [_paragraph("juliet")])
    doc.save(path)
    doc.close()
    return path


@pytest.fixture()
def parsed(tmp_path: Path):
    return parse_pdf(_book(tmp_path / "book.pdf"))


def _unit_with(parsed, marker: str):
    return next(unit for unit in parsed.units if marker.capitalize() in unit.text)


def test_title_author_and_page_count(parsed):
    assert parsed.parser == PARSER_NAME
    assert parsed.page_count == 5
    assert parsed.title == "The Winter Statue"
    assert parsed.author == "Jane Example"  # the "(1901)" year is dropped
    assert len(parsed.content_hash) == 64


def test_sections_from_headings(parsed):
    titles = [section.title for section in parsed.sections]
    # The title page is front matter, not a section; the wrapped heading is one title.
    assert titles == ["Chapter One", "Chapter Two: The Long Road Home Through the Winter Forest"]
    one, two = parsed.sections
    assert (one.id, one.page_start, one.page_end) == ("s1", 2, 3)
    assert (two.id, two.page_start, two.page_end) == ("s2", 4, 5)


def test_units_are_bounded_and_carry_real_pages(parsed):
    one, two = parsed.sections
    assert len(one.unit_ids) == 2, "630 words must split into two units"
    assert len(two.unit_ids) == 1
    assert all(unit.id.startswith(unit.section_id) for unit in parsed.units)
    assert [unit.id for unit in parsed.units] == one.unit_ids + two.unit_ids
    for unit in parsed.units:
        assert 120 <= unit.word_count <= 700
        section = next(s for s in parsed.sections if s.id == unit.section_id)
        assert section.page_start <= unit.page_start <= unit.page_end <= section.page_end

    # Every marker is in exactly one unit, whose page range covers the page it was printed on.
    printed_on = {"alpha": 2, "bravo": 2, "charlie": 2, "delta": 3, "echo": 3, "foxtrot": 3, "golf": 3, "hotel": 4, "india": 4, "juliet": 5}
    for marker, page in printed_on.items():
        holders = [unit for unit in parsed.units if marker.capitalize() in unit.text]
        assert len(holders) == 1, marker
        assert holders[0].page_start <= page <= holders[0].page_end, marker
    first, second = (next(u for u in parsed.units if u.id == uid) for uid in one.unit_ids)
    assert (first.page_start, first.page_end, first.word_count) == (2, 3, 450)
    assert (second.page_start, second.page_end, second.word_count) == (3, 3, 180)
    assert _unit_with(parsed, "echo") is first and _unit_with(parsed, "foxtrot") is second
    assert (_unit_with(parsed, "juliet").page_start, _unit_with(parsed, "juliet").page_end) == (4, 5)
    assert parsed.word_count == sum(unit.word_count for unit in parsed.units)
    # No heading or title-page text leaks into the body units.
    assert not any("Chapter" in unit.text or "Jane Example" in unit.text for unit in parsed.units)


def test_blank_pdf_raises_no_text_error(tmp_path: Path):
    path = tmp_path / "blank.pdf"
    doc = fitz.open()
    doc.new_page()
    doc.new_page()
    doc.save(path)
    doc.close()
    with pytest.raises(NoTextError):
        parse_pdf(path)


def test_ligatures_become_plain_letters():
    # Typeset PDFs extract "off" as "o\ufb00"; the lettering fonts have no glyph for it
    # (acceptance run 4 drew a missing-glyph box inside a quote).
    assert _clean("take it o\ufb00 \ufb03ce \ufb04 \ufb01ne \ufb02y") == "take it off ffice ffl fine fly"


def test_page_words_sum_to_the_word_count(parsed):
    from app.scope import page_words

    words = page_words(parsed.to_dict()["units"], parsed.page_count)
    assert len(words) == parsed.page_count  # index = PDF page - 1
    assert sum(words) == parsed.word_count
    assert words[0] == 0  # the title page has no body text
    assert all(w > 0 for w in words[1:])


def _wide_book(path: Path, lines: list[str], *, chapters: int = 1) -> Path:
    """Pages wide enough for lines of 400 letters, 30 to a page. A line of a PDF ends a word."""
    doc = fitz.open()
    for chapter in range(chapters):
        for start in range(0, len(lines), 30):
            page = doc.new_page(width=3200, height=842)
            if start == 0:
                page.insert_text((LEFT, 60), f"Chapter {chapter + 1}", fontsize=HEADING)
            for row, line in enumerate(lines[start : start + 30]):
                page.insert_text((LEFT, 110 + row * 20), line, fontsize=BODY)
    doc.save(path)
    doc.close()
    return path


def test_a_text_with_few_spaces_counts_by_its_letters(tmp_path):
    """Twelve letters are a word at the least, so that a limit in words limits the text."""
    parsed = parse_pdf(_wide_book(tmp_path / "few-spaces.pdf", ["x" * 400] * 130, chapters=4))
    letters = sum(len(unit.text) for unit in parsed.units)
    assert letters > 200_000 and sum(len(unit.text.split()) for unit in parsed.units) == 520
    assert letters // 12 - len(parsed.units) <= parsed.word_count <= letters // 12
    assert [unit.word_count for unit in parsed.units] == [len(unit.text) // 12 for unit in parsed.units]


def test_a_short_tail_with_few_spaces_counts_by_its_letters_too(tmp_path):
    """The rest of a chapter that is too short for a unit of its own goes into the one before."""
    plain = ["the swallow carried a small gold leaf across the cold city at night"] * 40
    [unit] = parse_pdf(_wide_book(tmp_path / "tail.pdf", [*plain, *["x" * 400] * 60])).units
    assert len(unit.text.split()) == 40 * 13 + 60
    assert len(unit.text) // 12 - 2 <= unit.word_count <= len(unit.text) // 12


def test_the_words_of_a_section_are_those_of_its_units(tmp_path):
    """The person adds up the sections that they choose, and the server the units that these have."""
    parsed = parse_pdf(_wide_book(tmp_path / "sections.pdf", ["x" * 400] * 20 + ["one two three four five six"] * 40, chapters=3))
    words = {unit.id: unit.word_count for unit in parsed.units}
    assert [section.word_count for section in parsed.sections] == [sum(words[one] for one in section.unit_ids) for section in parsed.sections]
    assert parsed.word_count == sum(section.word_count for section in parsed.sections) > 3 * (240 + 20)


def test_a_book_with_too_many_letters_is_over_the_limit(tmp_path):
    from app.preflight import build_preflight
    from app.settings import Settings

    parsed = parse_pdf(_wide_book(tmp_path / "over.pdf", ["x" * 400] * 130, chapters=5))
    told = build_preflight("book", parsed.page_count, parsed.word_count, len(parsed.sections), Settings())
    assert told["blocking_reasons"][0].startswith("This book has 21,"), told["blocking_reasons"]


@pytest.mark.parametrize("name, words, title, author", [
    ("backend/samples/andersen/andersen-four-tales.pdf", 4775, "Four Tales by Hans Christian Andersen", "Hans Christian Andersen (Project Gutenberg eBook #1597)"),
    ("scripts/acceptance/books/civil-disobedience.pdf", 9339, "On the Duty of Civil Disobedience", "Henry David Thoreau"),
    ("scripts/acceptance/books/happy-prince-and-other-tales.pdf", 16159, "The Happy Prince and Other Tales", "Oscar Wilde"),
    ("scripts/acceptance/books/happy-prince-two-tales.pdf", 5794, "The Happy Prince and Other Tales (first two tales)", "Oscar Wilde"),
    ("scripts/acceptance/books/indian-why-stories-eight.pdf", 10767, "Seven Why Stories and a Trickster Tale", "Frank B. Linderman"),
    ("scripts/acceptance/books/jataka-tales-thirteen.pdf", 7306, "Thirteen Jataka Tales", "Retold by Ellen C. Babbitt"),
    ("scripts/acceptance/books/just-so-three-tales.pdf", 9419, "Three Just So Stories", "Rudyard Kipling"),
    ("scripts/acceptance/books/on-a-piece-of-chalk.pdf", 8699, "On a Piece of Chalk", "Thomas Henry Huxley"),
    ("scripts/acceptance/books/self-reliance.pdf", 10031, "Self-Reliance", "Ralph Waldo Emerson"),
], ids=lambda value: Path(value).stem if str(value).endswith(".pdf") else "")  # fmt: skip
def test_a_real_book_counts_its_words_and_has_its_names(name, words, title, author):
    parsed = parse_pdf(Path(__file__).parents[2] / name)
    assert parsed.word_count == words == sum(len(unit.text.split()) for unit in parsed.units)
    assert (parsed.title, parsed.author) == (title, author)


@pytest.mark.parametrize("passwords, locked", [({"user_pw": "a", "owner_pw": "b"}, True), ({"owner_pw": "b"}, False)], ids=["to open", "to change"])
def test_a_pdf_that_needs_a_password_says_so(tmp_path, passwords, locked):
    """A password that only guards printing or changing does not stop the reading."""
    path = tmp_path / "book.pdf"
    with fitz.open(_book(tmp_path / "plain.pdf")) as doc:
        doc.save(path, encryption=fitz.PDF_ENCRYPT_AES_256, **passwords)
    if not locked:
        assert parse_pdf(path).units
        return
    with pytest.raises(LockedPdfError) as error:
        parse_pdf(path)
    assert str(error.value) == "This PDF is locked with a password. Upload one without a password."


# --- what a PDF says about itself has a limit ---


def _saying(path: Path, title: str, author: str, sections: list[str] = ()) -> Path:
    """The book of these tests with this in its data and on its last page (as much of it as counts), and with these sections
    in its outline, from page 2 on."""
    with fitz.open(_book(path.with_suffix(".plain"))) as doc:
        page = doc.new_page(width=9000)
        for row, name in enumerate((title, author)):
            page.insert_text((LEFT, 100 + 100 * row), name[:300], fontsize=BODY)
        doc.set_metadata({"title": title, "author": author})
        if sections:
            doc.set_toc([[1, name, 2 + number] for number, name in enumerate(sections)])
        doc.save(path)
    return path


def test_a_long_title_author_and_section_are_cut_at_the_end_of_a_word(tmp_path):
    parsed = parse_pdf(_saying(tmp_path / "book.pdf", "river " * 100_000, "ocean " * 100_000, ["forest " * 1000, "Short"]))
    assert parsed.title == ("river " * 50).strip()  # 299 letters
    assert parsed.author == ("ocean " * 50).strip()
    assert [s.title for s in parsed.sections] == [("forest " * 28).strip(), "Short"]  # 195 letters: 202 are too many


def test_one_long_word_is_cut_where_the_limit_is(tmp_path):
    parsed = parse_pdf(_saying(tmp_path / "book.pdf", "a" * 5000, "b" * 5000, ["c" * 5000]))
    assert (parsed.title, parsed.author, parsed.sections[0].title) == ("a" * 300, "b" * 300, "c" * 200)


def test_what_is_just_short_enough_stays_whole(tmp_path):
    title, section = "It ends in " + "a" * 289, "It ends in " + "b" * 189
    parsed = parse_pdf(_saying(tmp_path / "book.pdf", title, title, [section]))
    assert (parsed.title, parsed.author, parsed.sections[0].title) == (title, title, section)
    parsed = parse_pdf(_saying(tmp_path / "book.pdf", title + "a", title + " a", [section + "b"]))
    assert (parsed.title, parsed.author, parsed.sections[0].title) == ("It ends in", title, "It ends in")


def test_a_title_and_an_author_on_the_first_page_are_cut_too(tmp_path):
    with fitz.open() as doc:
        page = doc.new_page(width=9000)
        for row in range(5):  # a heading of five lines
            page.insert_text((LEFT, 60 + 30 * row), "a" * 80, fontsize=HEADING)
        page.insert_text((LEFT, 300), "b" * 1000, fontsize=BODY)
        _write_page(doc, [], [_paragraph("alpha"), _paragraph("bravo")])
        doc.save(tmp_path / "book.pdf")
    parsed = parse_pdf(tmp_path / "book.pdf")
    assert (parsed.title, parsed.author) == (" ".join(["a" * 80] * 3), "b" * 300)


@pytest.mark.parametrize("names", ["in the outline", "on the page"])
def test_a_book_has_at_most_a_thousand_sections_and_loses_no_text(tmp_path, names):
    """The names of the sections after that are text of the last one."""
    count = 1003
    with fitz.open() as doc:
        for number in range(1, count + 1):
            page = doc.new_page()
            if names == "on the page":
                page.insert_text((LEFT, 72), f"Name {number}", fontsize=HEADING)
            page.insert_text((LEFT, 200), f"Text {number}", fontsize=BODY)
            if number == 1:  # a first section that is very short would be front matter
                page.insert_textbox(fitz.Rect(LEFT, 202, RIGHT, 700), "river " * 130, fontsize=BODY)
        if names == "in the outline":
            doc.set_toc([[1, f"Name {number}", number] for number in range(1, count + 1)])
        doc.save(tmp_path / "book.pdf")
    parsed = parse_pdf(tmp_path / "book.pdf")
    assert [s.title for s in parsed.sections] == [f"Name {number}" for number in range(1, 1001)]
    last = parsed.sections[-1]
    assert (last.page_start, last.page_end, last.unit_ids) == (1000, 1003, ["s1000u1"])
    text = parsed.units[-1].text
    assert [word for word in text.split() if word != "river"] == (
        "Text 1000 Name 1001 Text 1001 Name 1002 Text 1002 Name 1003 Text 1003".split()
    )


# --- what a PDF hides about itself: its data names the computer's user, or a file, and nobody sees that on a page ---

HIDDEN_TITLE, HIDDEN_AUTHOR = "Microsoft Word - quarrel with my landlord final.docx", "Sam Machine"


def _hiding(path: Path, says: dict, lines: list[str] = (), *, page: int = 1, outline: list[str] = ()) -> Path:
    """A PDF with this in its data. Its pages are plain text, but for these lines on one of them."""
    with fitz.open() as doc:
        for number in range(1, max(page, 3) + 1):
            sheet = doc.new_page()
            if number == page:
                for row, line in enumerate(lines):
                    sheet.insert_text((LEFT, 60 + 40 * row), line, fontsize=BODY)
            sheet.insert_textbox(fitz.Rect(LEFT, 300, RIGHT, 700), _paragraph(f"page{number}", 150), fontsize=BODY)
        doc.set_metadata(says)
        if outline:
            doc.set_toc([[1, name, 1 + number] for number, name in enumerate(outline)])
        doc.save(path)
    return path


def _author(tmp_path, hidden: str, lines: list[str], **where) -> str:
    """The author of a PDF that hides this one and has these lines, after a first page that names nobody."""
    return parse_pdf(_hiding(tmp_path / "book.pdf", {"author": hidden}, lines, **{"page": 2, **where})).author


def _first_page(tmp_path, says: dict, *lines: str) -> tuple[str, str]:
    """The title and the author of a PDF that has these lines on page 1. One that begins with "# " is in the letters of a
    heading, with "## " in those of a smaller one."""
    with fitz.open(_hiding(tmp_path / "plain.pdf", says)) as doc:
        for row, line in enumerate(lines):
            size = {"#": HEADING, "##": HEADING - 4}.get(line.split()[0], BODY)
            doc[0].insert_text((LEFT, 40 + 60 * row), line.lstrip("# "), fontsize=size)
        doc.save(tmp_path / "book.pdf")
    parsed = parse_pdf(tmp_path / "book.pdf")
    return parsed.title, parsed.author


@pytest.mark.parametrize("lines, told", [
    (["# The Old Mill", "Jane Example"], ("The Old Mill", "")),  # does not say that she is the author
    (["# The Old Mill", "A Tale", "by Jane Example"], ("The Old Mill", "Jane Example")),
    (["# The Old Mill", "# By Jane Example"], ("The Old Mill By Jane Example", "Jane Example")),
    (["# The Old Mill", "by hand"], ("The Old Mill", "")),
    (["# The Old Mill", "By Jane Example, 12 Mill Street"], ("The Old Mill", "")),
    (["# The Old Mill", "By Christmas the mill stood still and nobody came to it"], ("The Old Mill", "")),  # a text
    (["Jane Example", "12 Mill Street, Milltown 4711", "jane@example.test"], ("", "")),
    (["# Jane Example", "# 12 Mill Street", "# jane@example.test"], ("", "")),
    (["CONFIDENTIAL", "Patient: Max Sample"], ("", "")),
    (["# +44 0000 000000", "jane@example.test"], ("", "")),
    (["# Tel. 0000-000 00 00"], ("", "")),
    (["12 March 2024", "Dear Jane,"], ("", "")),
    (["# jane@example.test", "A Note", "# The Old Mill"], ("The Old Mill", "")),
    (["# The Old Mill", "## 12 Mill Street, Milltown"], ("The Old Mill", "")),
])  # fmt: skip
def test_the_first_page_gives_a_heading_and_who_says_to_be_the_author(tmp_path, lines, told):
    """In place of hidden names that no page shows. Any other line can be an address, or the person a letter is about."""
    assert _first_page(tmp_path, {"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR}, *lines) == told


@pytest.mark.parametrize("line, author", [
    ("Jane Example", "Jane Example"),
    ("Jane Example (1901)", "Jane Example"),
    ("Jane Example (eBook #1597)", "Jane Example (eBook #1597)"),
    ("by Jane Example", "Jane Example"),
    ("Retold by Jane Example", "Retold by Jane Example"),
    ("12 Mill Street, Milltown 4711", ""),
    ("jane@example.test", ""),
    ("Patient: Max Sample", ""),
    ("Dear Jane,", ""),
    ("Jane Example (0000 0000000)", ""),
    ("Jane Example (jane@example.test)", ""),
])  # fmt: skip
def test_with_no_author_in_the_data_the_line_under_the_title_counts_if_it_can_be_one(tmp_path, line, author):
    """The next line does not take its place."""
    assert _first_page(tmp_path, {}, "# The Old Mill", line, "Max Sample") == ("The Old Mill", author)
    assert _first_page(tmp_path, {}, "The Old Mill", line, "Max Sample") == ("", author)


@pytest.mark.parametrize("lines, told", [
    (["## The", "# Old Mill", "## A Tale"], ("Old Mill", "")),
    (["# The", "# Old Mill", "## A Tale", "Jane Example"], ("The Old Mill", "Jane Example")),
    (["## Sample Press", "Milltown", "# The Old Mill", "Jane Example"], ("The Old Mill", "Jane Example")),
    (["## Volume 1", "# The Old Mill"], ("The Old Mill", "")),
    (["# The Old Mill", "## A Tale", "# The River"], ("The Old Mill", "")),  # the first of two that are as large
    (["## The Old Mill", "# O"], ("The Old Mill", "")),  # the large letter with which a text begins
    (["# jane@example.test", "## The Old Mill"], ("The Old Mill", "")),
    (["# arXiv:1401.0000v1 [cs.XX] 1 Jan 2014", "## The Old Mill"], ("The Old Mill", "")),  # on the margin of many papers
])  # fmt: skip
def test_the_title_is_the_heading_in_the_largest_letters_and_the_author_stands_under_it(tmp_path, lines, told):
    assert _first_page(tmp_path, {}, *lines) == told


def test_a_line_under_another_heading_is_no_author(tmp_path):
    text = "The mill stood by the river and the river ran to the town"
    for last in ("Max Sample", "Continued on the next page"):
        assert _first_page(tmp_path, {}, "# Medical report", text, "## Findings", text, last) == ("Medical report", "")
        assert _first_page(tmp_path, {}, "# Medical report", text, last) == ("Medical report", last)  # as before


@pytest.mark.parametrize("title", [
    "20000 Leagues Under the Sea", "Minutes of 2024-03-12", "Protokoll 12.03.2024", "The Old Mill, Vol. 1 (1901-1910)", "1984", "Catch-22",
    "The Old Mill, 1901", "ISBN 978-0-00-000000-2", "12 Mill Street, Milltown 47110",
])  # fmt: skip
def test_a_title_that_both_the_data_and_a_page_have_may_have_a_long_number(tmp_path, title):
    """A street looks no different from such a title."""
    assert _first_page(tmp_path, {"title": title}, f"# {title}") == (title, "")
    assert _first_page(tmp_path, {"title": title}, "# The River", title) == (title, "")


@pytest.mark.parametrize("title", ["jane@example.test", "Letter to jane@example.test", "+44 0000 000000", "(0000) 000-0000", "978-0-00-000000-2"])
def test_a_mail_address_or_a_telephone_number_is_no_title_even_when_a_page_has_it(tmp_path, title):
    """Some programs write the first line of a letter into the data. A bare ISBN looks like a telephone number."""
    assert _first_page(tmp_path, {"title": title}, f"# {title}") == ("", "")
    assert _first_page(tmp_path, {"title": title}, "# The River", title) == ("The River", "")


@pytest.mark.parametrize("title", ["The Great War 1914-1918", "2001: A Tale", "20 000 Rivers", "The Old Mill, 1901"])
def test_a_title_may_have_a_year_or_a_number(tmp_path, title):
    assert _first_page(tmp_path, {}, f"# {title}") == (title, "")


def test_a_title_and_an_author_that_stand_on_no_page_do_not_count(tmp_path):
    """The first page names both, but it does not say that she is the author. Nothing of the hidden ones is in what is kept."""
    path = _book(tmp_path / "book.pdf")
    with fitz.open(path) as doc:
        doc.set_metadata({"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR, "subject": "Sam Machine", "keywords": "landlord"})
        doc.saveIncr()
    parsed = parse_pdf(path)
    assert (parsed.title, parsed.author) == ("The Winter Statue", "")
    assert not any(word in repr(parsed.to_dict()) for word in ("Sam", "Machine", "Word", "landlord"))


def test_with_no_name_on_the_first_page_either_there_is_none(tmp_path):
    parsed = parse_pdf(_hiding(tmp_path / "book.pdf", {"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR}))
    assert (parsed.title, parsed.author) == ("", "")


def test_a_title_and_an_author_that_stand_on_a_page_count(tmp_path):
    """They are taken as the data spells them, and before what the first page seems to say."""
    path = _hiding(tmp_path / "book.pdf", {"title": "The Old Mill: A Tale", "author": "Jane Example"}, ["THE OLD MILL", "A tale", "by JANE EXAMPLE"], page=2)
    parsed = parse_pdf(path)
    assert (parsed.title, parsed.author) == ("The Old Mill: A Tale", "Jane Example")


@pytest.mark.parametrize("hidden, lines", [
    ("Jane Example", ["written by JANE  EXAMPLE, of the mill"]),
    ("Jane Example", ["a tale by Jane", "Example"]),
    ("Jane Exampleton", ["a tale by Jane Example-", "ton"]),
    ("Jane Example-Mill", ["a tale by Jane Example-", "Mill"]),
    ("Jane O\u2019Example", ["Jane O'Example"]),
    ("J. R. Example", ["J.R. Example"]),
    ("JR Example", ["J. R. Example"]),
    ("J. R. R. Example", ["JRR Example"]),
    ("A. S.", ["the mill", "A.S."]),
    ("Jane Example", ["J A N E  E X A M P L E"]),
    ("Jane Example", ["J a n e  E x a m p l e"]),
    ("jane example", ["jane example"]),
    ("Jane Example", ["JANE EXAMPLE'S MILL"]),
    ("Jane Example", ["the 'Jane Example' mill"]),
    ("O\u2019Example", ["O'EXAMPLE"]),
    ("Van Example", ["Ludwig van Example"]),
    ("Ludwig van Example", ["by Ludwig van Example"]),
    ("Rose", ["by Rose"]),
    ("J.R.R.Example", ["J. R. R. Example"]),
    ("Jane Example1, Max Sample2", ["Jane Example1, Max Sample2"]),
    ("sam.machine", ["by sam.machine"]),
    ("Saint-Example", ["SAINT-EXAMPLE"]),
    ("Example, Jane", ["Jane Example"]),
    ("Example, Jane R.", ["Jane R Example"]),
    ("Zo\u00eb Example", ["Zoe Example"]),
    ("Zoe\u0308 Example", ["Zo\u00eb Example"]),
    ("Jane Gri\ufb03n", ["Jane Griffin"]),
    ("\uff2a\uff41\uff4e\uff45 Example", ["Jane Example"]),
])  # fmt: skip
def test_an_author_may_be_spelled_another_way_on_the_page(tmp_path, hidden, lines):
    assert _author(tmp_path, hidden, lines) == hidden


@pytest.mark.parametrize("hidden, lines", [
    ("Ann Example", ["Joann Example", "Ann Examples"]),
    ("Ann", ["The Anniversary"]),
    ("Rose", ["the rose in the garden", "Rose Garden"]),
    ("J. Example", ["Jane Example"]),
    ("Jane Example", ["Jane Mary Example", "Example and Jane"]),
    ("...", ["..."]),
    ("&", ["Jane & Max"]),
    ("Tim E.", ["it was the first time that the mill stood still", "Time stood still", "TIME"]),
    ("Al L.", ["all of it", "All of it"]),
    ("Li Ke", ["as I like it", "Like a river", "LIKE"]),
    ("Ma Ke", ["to make bread", "Make bread"]),
    ("A. S.", ["as soon as the mill stood still", "As it was", "AS SOON"]),
    ("I. T.", ["it was so", "IT was so"]),
    ("May I.", ["If only I may I will"]),
    ("Don T.", ["Don't come to the mill", "DON'T"]),
    ("Sam S.", ["Sam's mill"]),
    ("So He", ["So he said"]),
    ("A. Baker", ["she was the child of a baker", "A baker came"]),
    ("Rose", ["a letter by Rose and Max"]),
    ("sam.machine", ["Sam Machine"]),
    ("sam_machine", ["Sam Machine"]),
    ("sammachine", ["Sam Machine", "Sam", "Machine"]),
    ("Sam_Machine", ["Sam Machine"]),
    ("s.machine", ["S. Machine"]),
    ("jane@example.test", ["jane@example.test"]),
])  # fmt: skip
def test_what_only_looks_like_the_hidden_author_does_not_count(tmp_path, hidden, lines):
    assert _author(tmp_path, hidden, lines) == ""


def test_a_name_of_one_word_must_be_a_line_of_its_own(tmp_path):
    assert _author(tmp_path, "Rose", ["The Garden", "ROSE."]) == "Rose"
    for title, line, told in (("Garden", "Garden", "Garden"), ("Report", "a report on the garden and on the mill beside the river", "")):
        path = _hiding(tmp_path / "title.pdf", {"title": title}, [line], page=2)
        assert parse_pdf(path).title == told


@pytest.mark.parametrize("hidden, page, stands", [
    ("\u5f20\u4e09", "\u5f20\u4e09 \u8457", True),  # Chinese: a name and "wrote"
    ("\u5f20\u4e09", "\u4f5c\u8005\uff1a\u5f20 \u4e09", True),  # "author:" and the name, with a space in it
    ("\u5c71\u7530\u592a\u90ce", "\u5c71\u7530 \u592a\u90ce \u8457", True),  # Japanese
    ("\ud64d\uae38\ub3d9", "\ud64d\uae38\ub3d9 \uc9c0\uc74c", True),  # Korean
    ("\u5f20\u4e09", "\u6cb3\u8fb9\u7684\u5f20\u4e09\u6765\u5230\u4e86\u78e8\u574a", False),  # in the middle of a text
    ("\u68ee", "\u68ee\u306e\u4e2d\u3067", False),  # one letter, a name and a word: "in the wood"
    ("\u68ee", "\u68ee", True),
    ("I\u015f\u0131k Yolu", "I\u015eIK YOLU", True),  # Turkish capitals
    ("\u0130pek Yolu", "\u0130PEK YOLU", True),
    ("Jane Stra\u00dfe", "JANE STRASSE", True),
    ("Jane Example", "Jane Ex\u00adample", True),  # a hyphen that shows only at the end of a line
])  # fmt: skip
def test_a_name_in_other_scripts_stands_beside_its_role(hidden, page, stands):
    from app.sources.pdf_names import Page, author_of

    assert author_of([hidden], [Page(f"the mill\n{page}\nthe river")], []) == (hidden if stands else "")


@pytest.mark.parametrize("hidden, lines, told", [
    ("Jane Example; Sam Machine", ["Jane Example"], "Jane Example"),
    ("Sam Machine and Jane Example", ["Jane Example"], "Jane Example"),
    ("Sam Machine, Jane Example & Max Sample", ["Jane Example", "Max Sample"], "Jane Example; Max Sample"),
    ("Example, Jane; Machine, Sam", ["Jane Example"], "Example, Jane"),
    ("Max Sample, Jane Example, and Ann Other", ["Ann Other", "Jane Example", "Max Sample"], "Max Sample, Jane Example, and Ann Other"),
    ("Jane Example (sam.machine@example.test), Max Sample", ["Jane Example", "Max Sample"], "Max Sample"),
    ("Sam Machine; Ann Machine", ["Jane Example"], ""),
])  # fmt: skip
def test_of_several_authors_those_count_that_stand_on_the_pages(tmp_path, hidden, lines, told):
    assert _author(tmp_path, hidden, lines) == told


def test_only_the_first_fifteen_pages_are_a_place_for_names(tmp_path):
    assert _author(tmp_path, "Jane Example", ["Jane Example"], page=15) == "Jane Example"
    assert _author(tmp_path, "Jane Example", ["Jane Example"], page=16) == ""


def test_a_name_in_the_outline_that_stands_on_no_page_is_no_title(tmp_path):
    """A program that joins PDFs writes the names of their files there. The heading of page 1 counts, also with an outline."""
    outline = ["quarrel with my landlord final.pdf", "Part Two"]
    assert parse_pdf(_hiding(tmp_path / "book.pdf", {"title": HIDDEN_TITLE}, outline=outline)).title == ""
    with fitz.open(_book(tmp_path / "plain.pdf")) as doc:
        doc.set_toc([[1, name, page] for page, name in enumerate(outline, 1)])
        doc.save(tmp_path / "book.pdf")
    assert parse_pdf(tmp_path / "book.pdf").title == "The Winter Statue"


def _title(tmp_path, hidden: str, lines: list[str]) -> str:
    path = _hiding(tmp_path / "book.pdf", {"title": hidden}, lines)
    told = parse_pdf(path).title
    assert parse_pdf(path, {"title": hidden}).title == parse_pdf(path, {"title": told}).title == told  # a book from before, twice
    return told


@pytest.mark.parametrize("hidden, lines, told", [
    ("The Old Mill: How a River Fed a Town", ["A Note", "The Old Mill"], "The Old Mill"),
    ("The Old Mill - Second Edition", ["A Note", "THE OLD", "MILL"], "The Old Mill"),
    ("The Old Mill \u2013 A Story", ["A Note", "The Old Mill"], "The Old Mill"),
    ("The Old Mill : A Story", ["A Note", "The Old Mill"], "The Old Mill"),
    ("Millstones: A Story", ["A Note", "Millstones"], "Millstones"),
    ("The Old Mill: A Story - Second Edition", ["A Note", "The Old Mill"], "The Old Mill"),  # up to the first of them
    ("The Old Mill - Sam Machine.pdf", ["A Note", "The Old Mill"], "The Old Mill"),
    ("The Old Mill: A Story", ["A Note", "The Old Mill", "A Story"], "The Old Mill: A Story"),  # the whole stands
])  # fmt: skip
def test_a_title_counts_up_to_its_colon_when_only_that_part_stands(tmp_path, hidden, lines, told):
    """Many covers show the title and leave out what follows it, or show that in other words."""
    assert _title(tmp_path, hidden, lines) == told


@pytest.mark.parametrize("hidden, lines", [
    ("The Old Mill: A Story", ["A Note", "The New Mill", "A Story"]),  # only what follows it stands
    ("Millstones: A Story", ["A Note", "About millstones and rivers"]),  # one word, inside a line
    ("Well-Known Mills", ["A Note", "Well"]),  # no dash between two words
    (": A Story", ["A Note", "The Old Mill"]),
    ("10 - quarrel", ["A Note", "10"]),  # the number of a page
    ("10:30 to the Mill", ["A Note", "10"]),
    ("Microsoft Word - quarrel", ["A Note", "Microsoft Word"]),
    ("C:\\letters\\quarrel", ["A Note", "C"]),
    ("A. Baker - Letter", ["A Note", "she was the child of a baker"]),
    ("I. Will: A Letter", ["A Note", "and so I will"]),
])  # fmt: skip
def test_a_part_of_a_title_has_to_stand_by_the_same_rule(tmp_path, hidden, lines):
    assert _title(tmp_path, hidden, lines) == ""


def _section_names(tmp_path, outline: list[str], lines: list[str] = (), **where) -> list[str]:
    return [section.title for section in parse_pdf(_hiding(tmp_path / "book.pdf", {}, lines, outline=outline, **where)).sections]


@pytest.mark.parametrize("hidden", [
    "quarrel with my landlord final.pdf", "Quarrel.DOCX", "quarrel.doc", "quarrel.odt", "quarrel.rtf", "quarrel.txt", "quarrel.indd", "quarrel.tex",
    "quarrel.dvi", "quarrel.pages", "quarrel.pptx", "quarrel.xls", "quarrel.JPG", "quarrel.pdf - page 3", "quarrel.pdf (12)", "quarrel.pdf p. 4",
    "quarrel.pdf 3/12", "quarrel.pdf#page=3", "file:///C:/letters/quarrel", "C:\\letters\\quarrel", "\\\\server\\quarrel", "/letters/quarrel", "~/quarrel",
    "Microsoft Word - quarrel", "Microsoft Office Word - quarrel", "(Microsoft Word - quarrel)", "Microsoft Word \u2014 quarrel",
    "quarrel.pdf page 3 of 5", "quarrel.pdf Seite 3", "quarrel.docx - Google Docs", "quarrel.docx [Compatibility Mode]", "quarrel.xlsx - Sheet1",
    "quarrel.pdf - page iii", "quarrel (1).pdf", "quarrel_.pdf_old", "Users\\sam\\quarrel", "quarrel.hwp", "quarrel.vsdx", "quarrel.dwg", "quarrel.pub",
    "quarrel.xml", "quarrel.xlsb", "quarrel.dotx", "quarrel.wps", "quarrel.eml", "quarrel.msg", "quarrel.zip", "quarrel.ai",
    "quarrel.pages - page 3", "quarrel.key (2)",
])  # fmt: skip
def test_a_section_is_not_named_after_a_file_that_no_page_shows(tmp_path, hidden):
    """The outline of a PDF that was joined from others has the names of their files. Only the name goes: the section stays."""
    plain = parse_pdf(_hiding(tmp_path / "plain.pdf", {}, outline=["One", "Two", "Three"])).to_dict()
    parsed = parse_pdf(_hiding(tmp_path / "book.pdf", {}, outline=["One", hidden, "Three"])).to_dict()
    assert [section["title"] for section in parsed["sections"]] == ["One", "Section 2", "Three"]
    assert "uarrel" not in repr(parsed)
    plain["sections"][1]["title"], parsed["content_hash"] = "Section 2", plain["content_hash"]
    assert parsed == plain  # the ids, the borders, the units and the counts


@pytest.mark.parametrize("name", [
    "Chapter 1.1", "The .txt file", "www.example.test", "Node.js", "Drive C: and the others", "Either/Or", "Microsoft Word", "The pages", "1.", "Mr. Pages",
    "1. Key Words", "org.example.date", "The text.Then more", "Notes.Textual", "The \\alpha decay", "Vol. 2.Key ideas", "example.ai and others",
])  # fmt: skip
def test_a_section_keeps_a_name_that_is_not_that_of_a_file(tmp_path, name):
    """Whether its page shows it or not: many outlines name a chapter in other words than the page."""
    assert _section_names(tmp_path, ["One", name]) == ["One", name]


def test_a_section_keeps_the_name_of_a_file_that_stands_on_its_page(tmp_path):
    outline = ["One", "Working with notes.txt"]
    assert _section_names(tmp_path, outline, ["WORKING WITH", "NOTES.TXT"], page=2) == outline
    assert _section_names(tmp_path, outline, ["Working with notes.txt"], page=3) == ["One", "Section 2"]  # another page than its own
    late = [*(f"Part {number}" for number in range(1, 20)), "notes.txt"]  # a page on which no title is looked for
    assert _section_names(tmp_path, late, ["notes.txt"], page=20) == late


def test_the_name_of_a_file_is_looked_for_once_on_a_page(tmp_path, monkeypatch):
    """However often the outline has it: a small PDF could keep the reading busy with that."""
    from app.sources import pdf_source

    looked = []
    monkeypatch.setattr(pdf_source, "is_shown", lambda name, page: looked.append(name))
    with fitz.open(_hiding(tmp_path / "plain.pdf", {})) as doc:
        doc.set_toc([[1, "quarrel.pdf", 2]] * 500)
        doc.save(tmp_path / "book.pdf")
    parse_pdf(tmp_path / "book.pdf")
    assert looked == ["quarrel.pdf"]


def test_a_page_names_a_book_in_its_first_fifty_thousand_letters():
    from app.sources.pdf_names import Page, author_of

    assert author_of(["Jane Example"], [Page("river " * 8000 + "\nJane Example")], []) == "Jane Example"
    assert author_of(["Jane Example"], [Page("river " * 9000 + "\nJane Example")], []) == ""


def test_a_heading_on_the_page_names_a_section_whatever_it_is(tmp_path):
    with fitz.open() as doc:
        _write_page(doc, ["notes.txt"], [_paragraph("alpha"), _paragraph("bravo")])
        doc.save(tmp_path / "book.pdf")
    assert [section.title for section in parse_pdf(tmp_path / "book.pdf").sections] == ["notes.txt"]


def test_the_name_of_a_file_goes_and_the_other_name_on_its_page_stays(tmp_path):
    path = _hiding(tmp_path / "plain.pdf", {})
    for names, told in ((["quarrel.pdf", "Part One"], "Part One"), (["Part One", "quarrel.pdf"], "Part One"), (["a.pdf", "b.pdf"], "Section 1")):
        with fitz.open(path) as doc:
            doc.set_toc([[1, name, 1] for name in names])
            doc.save(tmp_path / "book.pdf")
        assert [section.title for section in parse_pdf(tmp_path / "book.pdf").sections] == [told]


def test_the_name_of_a_file_is_no_text_of_the_last_section_either(tmp_path, monkeypatch):
    """After the last section that is made, the names in the outline are text of that one."""
    from app.sources import pdf_source

    monkeypatch.setattr(pdf_source, "MAX_SECTIONS", 1)
    parsed = parse_pdf(_hiding(tmp_path / "book.pdf", {}, outline=["One", "quarrel.pdf", "Three"]))
    text = " ".join(unit.text for unit in parsed.units)
    assert [section.title for section in parsed.sections] == ["One"] and "Three" in text and "quarrel" not in text
    assert "\n\n\n" not in text  # nor an empty paragraph


def test_the_names_that_an_earlier_rule_took_are_looked_at_again(tmp_path):
    """What the pages show of them stays. For the rest the book is read like a new one."""
    lines = ["The Old Mill", "Jane Example", "The River", "Max Sample"]
    old, gone, empty = {"title": "The Old Mill", "author": "Jane Example"}, {"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR}, {"title": "", "author": ""}
    for says, new in ((gone, ("", "")), ({"title": "The River", "author": "Max Sample"}, ("The River", "Max Sample"))):
        path = _hiding(tmp_path / "book.pdf", says, lines)
        for names, told in ((old, ("The Old Mill", "Jane Example")), (gone, new), (empty, new), (None, new)):
            parsed = parse_pdf(path, names)
            assert (parsed.title, parsed.author) == told
    path = _hiding(tmp_path / "book.pdf", {}, ["jane@example.test", "12 Mill Street, Milltown 4711"])
    parsed = parse_pdf(path, {"title": "jane@example.test", "author": "12 Mill Street, Milltown 4711"})
    assert (parsed.title, parsed.author) == ("", "")  # as an earlier release took them from page 1


def test_a_real_book_that_was_saved_anew_keeps_its_title(tmp_path):
    """On a computer that writes its user and the name of the file into it. Its page 1 does not say who the author is."""
    book = Path(__file__).parents[1] / "samples/andersen/andersen-four-tales.pdf"
    with fitz.open(book) as doc:
        doc.set_metadata({"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR})
        doc.save(tmp_path / "saved-anew.pdf")
    plain, anew = parse_pdf(book), parse_pdf(tmp_path / "saved-anew.pdf")
    assert (plain.title, plain.author) == ("Four Tales by Hans Christian Andersen", "Hans Christian Andersen (Project Gutenberg eBook #1597)")
    assert (anew.title, anew.author) == (plain.title, "")


# --- half of a character: an emoji takes two places in some PDFs, and what cut it in two left one that nobody can store ---

HALVES = pytest.mark.parametrize(
    "utf_16, told", [("0041D83D", "A???"), ("0041DE00", "A???"), ("0041D83DDE00", "A\U0001f600")], ids=["first", "second", "both"]
)


@HALVES
def test_half_a_character_in_the_title_the_author_or_the_outline_is_replaced(tmp_path, utf_16, told):
    """PyMuPDF gives its three bytes one by one. A whole emoji stays."""
    import bson

    from helpers import pdf_that_says

    for where in ("Title", "Author", "toc"):
        (tmp_path / "book.pdf").write_bytes(pdf_that_says(where, utf_16))
        parsed = parse_pdf(tmp_path / "book.pdf")
        assert {"Title": parsed.title, "Author": parsed.author, "toc": parsed.sections[0].title}[where] == told
        bson.encode(parsed.to_dict())


def test_the_names_of_sections_that_become_text_have_no_half_characters(tmp_path):
    """After the last section that is made, the names in the outline are text of that one."""
    import bson

    from app.sources import pdf_source
    from helpers import pdf_that_says

    (tmp_path / "book.pdf").write_bytes(pdf_that_says("toc", "0041D83D", sections=3))
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(pdf_source, "MAX_SECTIONS", 1)
        patch.setattr(pdf_source, "UNIT_MIN_WORDS", 0)
        patch.setattr(pdf_source, "_apply_toc", lambda items, toc: items + [("heading", title, page) for _, title, page in toc])
        parsed = pdf_source.parse_pdf(tmp_path / "book.pdf")
    assert parsed.units[-1].text.endswith("line 15\n\nA??? A??? A???")
    bson.encode(parsed.to_dict())


def test_the_pictures_of_a_page_are_not_unpacked(monkeypatch, tmp_path):
    """A scanned book has a large picture on each page, with the text behind it. Unpacking them took 9 minutes for 308 pages, and
    only the text is used: without the pictures, one second."""
    with fitz.open() as doc:
        _write_page(doc, ["Chapter One"], [_paragraph("alpha")])
        doc[0].insert_image(doc[0].rect, pixmap=fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 60, 80)))
        _write_page(doc, [], [_paragraph("bravo")])
        doc.save(tmp_path / "scan.pdf")
    got, real = [], fitz.Page.get_text
    monkeypatch.setattr(fitz.Page, "get_text", lambda *args, **more: got.append(real(*args, **more)) or got[-1])

    parsed = parse_pdf(tmp_path / "scan.pdf")

    assert got and [block["type"] for page in got for block in page["blocks"] if block["type"] != 0] == []
    assert [section.title for section in parsed.sections] == ["Chapter One"]
    assert _unit_with(parsed, "alpha").text.count("Alpha") == 1 and "Bravo" in "".join(unit.text for unit in parsed.units)


def test_the_text_of_a_page_has_no_half_characters():
    """PyMuPDF puts U+FFFD there today. The database must not depend on it."""
    from app.sources.pdf_source import _page_lines

    class Page:
        def get_text(self, _kind, flags):
            spans = [{"text": "the \ud83d", "size": 11.0}, {"text": " mill \U0001f600", "size": 11.0}]
            return {"blocks": [{"type": 0, "lines": [{"spans": spans}]}]}

    assert _page_lines(Page())[0] == ("the ? mill \U0001f600", 11.0, True)


def test_a_pdf_with_more_than_3000_pages_is_not_read(tmp_path):
    from app.sources.pdf_source import TooManyPagesError

    with fitz.open() as doc:
        for _ in range(3000):
            doc.new_page()
        doc.save(tmp_path / "enough.pdf")
        pages = int(doc.xref_get_key(doc.pdf_catalog(), "Pages")[1].split()[0])
        doc.xref_set_key(pages, "Count", "100001")
        doc.save(tmp_path / "claims more.pdf")
    with pytest.raises(NoTextError):  # it was read
        parse_pdf(tmp_path / "enough.pdf")
    with pytest.raises(TooManyPagesError) as error:
        parse_pdf(tmp_path / "claims more.pdf")
    assert str(error.value) == "This PDF has too many pages. We can read up to 3,000."
