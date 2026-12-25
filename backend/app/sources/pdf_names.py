"""The title and the author of a PDF, and which names in its outline are those of files.

The data of a PDF can name the computer's user as its author and a file as its title, and no page shows that. So:

- A name from the data counts only when one of the first pages shows it (``_shown``): there a book names itself.
- Else the title is the heading of page 1 in the largest letters, or none. Then the book goes by the name of its file, which only
  its maker sees.
- Else the author is who page 1 calls so ("by Jane Example"), or none. Any other line of page 1 can be an address, or the person
  that a letter is about. Only when the data names no author at all, the line under that heading counts.
- An address, a telephone number and the like are no name (``_may_be_a_name``, ``_may_be_the_author``).
"""

from __future__ import annotations

import re
import unicodedata
from itertools import groupby

# In 158 books and papers, every title and author that stood on any page stood on one of the first 15.
NAMING_PAGES = 15
MAX_NAME = 300  # letters in the title and in the author
MAX_LETTERS = 50_000  # of a page; a full page of a book has 3,000

_CJK = "\u3005-\u30ff\u3400-\u9fff\uac00-\ud7a3"  # Chinese, Japanese and Korean: no space tells where a word ends
_SUBTITLE = re.compile(r"\s*:|\s+[-\u2013]\s+")
_BY = re.compile(r"^(?i:by)\s+(?=[^a-z\s])")
# An "@", a post code, a telephone number; not "1914-1918".
_ADDRESS = re.compile(r"@|\d{5}|(?<!\d)(?!\d{4} ?[-\u2013/] ?\d{4}(?!\d))\d(?:[ ()./-]*\d){6}")
_LOGIN = re.compile(r"_|^(?!(?:[A-Z]\.)+[A-Z])\S*\w[^\w\s]+\w\S*$")  # "sam_machine", "sam.machine", not "J.R.Example"
# How a path begins, and what a program calls the file that it prints. A file's ending counts anywhere: "a.pdf - page 3". One that
# is a word as well does not count before another word: "Vol. 2.Key ideas".
_PATH = re.compile(
    r"\(?(?:file:|[a-z]:[\\/]|\\|~?/\S|microsoft (?:office )?(?:word|excel|powerpoint|publisher|visio) [-\u2013\u2014] )", re.IGNORECASE
)
_ENDING = re.compile(
    r"[\w)\]-]\.(?:(?:ai|key|numbers|pages|pub)(?!\s*[^\W\d_])"
    r"|(?:pdf|docx?|docm|dotx?|odt|ods|odp|rtf|txt|md|tex|dvi|wpd|wps|hwp|pptx?|ppsx?|xls[xmb]?|csv|xml|html?|e?ps|xps"
    r"|indd|idml|qxd|vsdx?|dwg|epub|mobi|jpe?g|png|gif|tiff?|bmp|heic|webp|svg|psd|eml|msg|zip)(?![^\W\d_]))",
    re.IGNORECASE,
)


def _plain(text: str) -> str:
    """Without accents, ligatures and other forms of a letter, and signs that nobody sees."""
    text = unicodedata.normalize("NFKD", text).replace("\u0131", "i").replace("\u00df", "ss").replace("\u2019", "'")
    return unicodedata.normalize("NFC", "".join(c for c in text if not unicodedata.combining(c) and unicodedata.category(c) != "Cf"))


def _bare(text: str) -> str:
    """Lines of words with one space between two words, without punctuation, but for the apostrophe in "don't" ("Don T." is another
    name). A "\\v" stands where a hyphen parts a line."""
    text = _plain(re.sub(r"[-\u00ad\u2010\u2011]\s*\n\s*", "\v", text))
    text = re.sub(r"\B'|'\B", " ", text)
    text = "".join(c if c in "\n\v'" or unicodedata.category(c)[0] in "LMN" else " " for c in text)
    text = re.sub(r"\s+", lambda gap: next((c for c in "\n\v" if c in gap[0]), " "), text).strip()
    return re.sub(rf"(?<=[{_CJK}]) (?=[{_CJK}])", "", text)


class Page:
    """The text of a page, as names are looked for in it."""

    def __init__(self, text: str) -> None:
        self.spelled = _plain(text[:MAX_LETTERS]).casefold()
        self.bare = _bare(text[:MAX_LETTERS])
        self.letters = "".join(self.bare.casefold().split())


def _shown(name: str, pages: list[Page], *, person: bool = False) -> bool:
    """Capitals, accents and punctuation do not matter, and a word may be parted by a hyphen or set letter by letter. But there is
    a gap between two words ("Tim E." is not in "time"), if they are not two initials ("J. R.", "JR").

    One word, or initials only, prove little in the middle of a text ("Rose", "A. S."). They have to be a line of their own, or
    stand behind "by". In Chinese, Japanese and Korean a few letters beside a name of two or more may tell its role.

    A ``person`` has capitals on the page as well, at least in the longest word: "A. Baker" is not "a baker"."""
    words = _bare(name).split()
    if not words:
        return False
    pattern = ""
    for number, word in enumerate(words):
        gap = "" if not number else r"\s?" if len(words[number - 1]) == len(word) == 1 else r"\s"
        letters = [re.escape(letter) for letter in word]
        pattern += gap + "(" + r"\v?".join(letters) + "|" + r"\s".join(letters) + ")"
    if len(words) > 1 and any(len(word) > 1 for word in words):
        pattern = rf"(?<!\S){pattern}(?![^\s'])"
    elif re.fullmatch(f"[{_CJK}]{{2,}}", "".join(words)):
        pattern = rf"^(?:.{{0,4}}{pattern}|{pattern}.{{0,4}})$"
    else:
        pattern = rf"^(?:by )?{pattern}$"
    longest = [number for number, word in enumerate(words) if len(word) == max(map(len, words)) and not word[0].islower()]
    for page in pages:
        if "".join(words).casefold() in page.letters:
            for found in re.finditer(pattern, page.bare, re.IGNORECASE | re.MULTILINE):
                on_page = [word for word in found.groups() if word]
                if not person or not any(on_page[number][0].islower() for number in longest):
                    return True
    return False


def is_shown(name: str, page: Page) -> bool:
    return _shown(name[:MAX_NAME], [page])


def is_a_file(name: str) -> bool:
    return bool(_PATH.match(name) or re.search(r"\w\\\w", name) or _ENDING.search(name))


def _may_be_a_name(text: str) -> bool:
    return not _ADDRESS.search(text)


def _may_be_the_author(text: str) -> bool:
    """No line of a letter or a form either: "Dear Jane,", "Patient: Max Sample", "12 Mill Street"."""
    return not _ADDRESS.search(text) and not re.search(r"[\d:]|,$", re.sub(r"\([^()]*\)|\[[^][]*\]", "", text).strip())


def _is_short(paragraph: str) -> bool:
    return len(paragraph.split()) <= 8


def _heading(page_one: list[tuple[float, str]]) -> tuple[str, list[str]]:
    """The heading of page 1 in the largest letters, and the first paragraphs after it, up to the next heading. Lines of one
    size that follow each other are one heading. A single letter is none: many a text begins with a large one."""
    groups = [(size, [text for _, text in lines]) for size, lines in groupby(page_one, lambda one: one[0])]
    largest, heading, under = 0.0, "", []
    for number, (size, lines) in enumerate(groups):
        text = " ".join(lines)
        if size > largest and len(text) > 1 and _may_be_a_name(text):
            largest, heading = size, text
            under = next((lines for size, lines in groups[number + 1 :] if not size), [])
    return heading, under


def title_of(said: list[str], pages: list[Page], page_one: list[tuple[float, str]]) -> str:
    """What ``said`` names and a page shows, whole or up to its first colon or dash, as many covers show only that; or the
    heading of page 1. ``said``: the title in the data, and before it the one that an earlier rule took. ``page_one``: the
    paragraphs of page 1, each with the size of its letters if they are those of a heading, or 0."""
    for title in said:
        part = _SUBTITLE.split(title, maxsplit=1)[0]
        # Not the "C" of a path, nor "Microsoft Word", nor the number of a page.
        names = [title] if _PATH.match(title) or not any(map(str.isalpha, part)) else [title, part]
        for name in names:
            # A title in the data may have a long number, but be no mail address and no telephone number. What the data does not say
            # was a line of page 1. A part can be a person: "A. Baker - CV".
            may_be = (title == said[-1] and "@" not in name and any(map(str.isalpha, name))) or _may_be_a_name(name)
            if may_be and _shown(name, pages, person=name != title):
                return name
    return _heading(page_one)[0]


def author_of(said: list[str], pages: list[Page], page_one: list[tuple[float, str]]) -> str:
    """What ``said`` names and a page shows, of several authors those that it shows; or who page 1 says it is. As ``title_of``."""
    for author in said:
        # What the data does not say was a line of page 1.
        if (author == said[-1] or _may_be_the_author(author)) and (standing := _authors_that_stand(author, pages)):
            return standing
    if said[-1]:  # the data names an author, but no page does
        lines = [text for size, text in page_one if _BY.match(text) and (size or _is_short(text))]
    elif any(size for size, _ in page_one):
        lines = list(filter(_is_short, _heading(page_one)[1]))[:1]
    else:  # no line is larger than the others: the first one stands for the title
        lines = [text for _, text in page_one if _is_short(text)][1:2]
    line = next((_BY.sub("", text) for text in lines if _may_be_the_author(text)), "")
    return re.sub(r"\s*\(\d{3,4}\)$", "", line)


def _authors_that_stand(said: str, pages: list[Page]) -> str:
    def stands(name: str) -> bool:
        """Also "Example, Jane" as "Jane Example". A login only as it is spelled, and "A. Baker" not where "a baker" is meant."""
        turned = re.fullmatch(r"([^,]+),([^,]+)", name)
        if turned and stands(f"{turned[2].strip()} {turned[1].strip()}"):
            return True
        if not _may_be_a_name(name) or (_LOGIN.search(name) and not any(_plain(name).casefold() in page.spelled for page in pages)):
            return False
        return _shown(name, pages, person=True)

    if stands(said):
        return said
    names = []
    for one in said.split(";"):
        names += [one] if stands(one) else re.split(r",|&|\band\b", one, flags=re.IGNORECASE)
    names = [name.strip() for name in names if name.strip()]
    standing = [name for name in names if stands(name)]
    return said if standing and standing == names else "; ".join(standing)
