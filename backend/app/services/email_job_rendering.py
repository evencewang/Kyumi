"""Validate staff-authored email HTML without evaluating templates or changing its CSS.

The validation/extraction contract is mirrored by the API's email_job_rendering module.
Only the literal {{toldem.footer}} and {{toldem.username}} placeholders are supported.
"""

from __future__ import annotations

import html
import re
import unicodedata
from html.parser import HTMLParser
from typing import Literal
from urllib.parse import urlsplit

ContentFormat = Literal["fragment", "document"]
FOOTER_PLACEHOLDER = "{{toldem.footer}}"
USERNAME_PLACEHOLDER = "{{toldem.username}}"
_PLACEHOLDERS = (FOOTER_PLACEHOLDER, USERNAME_PLACEHOLDER)
_DOCUMENT = re.compile(r"<!doctype\s+html\b|<(?:html|head|body)\b", re.IGNORECASE)
_UNSUPPORTED_TEMPLATE = re.compile(r"\{\{|\{%|\{#")
_ACTIVE_CSS = re.compile(r"expression\s*\(|(?:javascript|vbscript)\s*:|-moz-binding|behavior\s*:", re.IGNORECASE)
_BLOCK_TAGS = frozenset({"address", "article", "blockquote", "br", "div", "h1", "h2", "h3", "h4",
                         "h5", "h6", "hr", "li", "ol", "p", "pre", "section", "table", "tr", "ul"})
_FORBIDDEN_TAGS = frozenset({"script", "iframe", "object", "embed", "form", "input", "button",
                            "textarea", "select", "base", "svg", "math", "frameset", "frame"})
_URL_ATTRIBUTES = frozenset({"href", "src", "background", "action", "formaction", "poster", "xlink:href"})


def normalize_username(value: str | None) -> str | None:
    """Normalize recipient metadata without treating it as HTML or template source."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Username must be a string")  # noqa: TRY004 - Pydantic converts ValueError into field validation.
    if any(unicodedata.category(char) in {"Cc", "Cf", "Cs", "Zl", "Zp"} for char in value):
        raise ValueError("Username must be a single line without control characters")
    cleaned = value.strip()
    if len(cleaned) > 120:
        raise ValueError("Username must be at most 120 characters")
    if _UNSUPPORTED_TEMPLATE.search(cleaned):
        raise ValueError("Username cannot contain template syntax")
    return cleaned or None


def _validate_template_syntax(value: str, placeholders: tuple[str, ...]) -> None:
    for placeholder in placeholders:
        value = value.replace(placeholder, "")
    if _UNSUPPORTED_TEMPLATE.search(value):
        raise ValueError(f"Unresolved email template syntax; supported placeholders: {', '.join(placeholders)}")


def validate_email_text(value: str) -> None:
    """Accept the literal name marker; the footer marker is exclusive to HTML."""
    if not value.strip():
        raise ValueError("Email text must not be empty")
    _validate_template_syntax(value, (USERNAME_PLACEHOLDER,))


def is_html_document(value: str) -> bool:
    return bool(_DOCUMENT.search(value))


def _validate_url(value: str) -> None:
    normalized = "".join(ch for ch in html.unescape(value) if not ch.isspace() and ord(ch) >= 32)
    scheme = urlsplit(normalized).scheme.lower()
    if scheme and scheme not in {"http", "https", "mailto", "tel", "cid"}:
        raise ValueError("Email HTML contains an unsupported URL scheme")


def _validate_css(value: str) -> None:
    value = html.unescape(value)
    value = re.sub(r"/\*.*?\*/", "", value, flags=re.DOTALL)
    value = re.sub(r"\\([0-9a-fA-F]{1,6})\s?", lambda match: chr(min(int(match[1], 16), 0x10ffff)), value)
    value = re.sub(r"\\([^\n])", r"\1", value)
    if _ACTIVE_CSS.search(value):
        raise ValueError("Email HTML contains unsupported active CSS")
    for match in re.finditer(r"url\s*\(([^)]*)\)", value, re.IGNORECASE):
        _validate_url(match[1].strip().strip("\"'"))


class _Validator(HTMLParser):
    def __init__(self, *, document: bool = False) -> None:
        super().__init__(convert_charrefs=True)
        self.open_counts: dict[str, int] = {}
        self.close_counts: dict[str, int] = {}
        self.hidden: list[str] = []
        self.document = document
        self.in_body = False
        self.body_end: tuple[int, int] | None = None
        self.body_placeholders = {placeholder: 0 for placeholder in _PLACEHOLDERS}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.open_counts[tag] = self.open_counts.get(tag, 0) + 1
        if tag == "body":
            self.in_body = True
        if tag in _FORBIDDEN_TAGS:
            raise ValueError(f"Email HTML does not support the {tag} element")
        if tag in {"head", "style", "title", "template", "noscript"}:
            self.hidden.append(tag)
        for key, value in attrs:
            if key.startswith("on") or key in {"srcdoc", "srcset"}:
                raise ValueError("Email HTML contains an unsupported active attribute")
            if value and any(placeholder in value for placeholder in _PLACEHOLDERS):
                raise ValueError("Email placeholders must be in visible email body text, not an attribute")
            if value and key in _URL_ATTRIBUTES:
                _validate_url(value)
            if value and key == "style":
                _validate_css(value)
        if tag == "meta" and any(k == "http-equiv" and (v or "").lower() == "refresh" for k, v in attrs):
            raise ValueError("Email HTML cannot redirect its preview")

    def handle_endtag(self, tag: str) -> None:
        self.close_counts[tag] = self.close_counts.get(tag, 0) + 1
        if tag == "body":
            self.in_body = False
            self.body_end = self.getpos()
        if tag in self.hidden:
            self.hidden.remove(tag)

    def handle_data(self, data: str) -> None:
        for placeholder in _PLACEHOLDERS:
            if placeholder in data:
                if self.hidden or (self.document and not self.in_body):
                    raise ValueError("Email placeholders must be in visible email body text")
                self.body_placeholders[placeholder] += data.count(placeholder)
        if "style" in self.hidden:
            _validate_css(data)

    def handle_comment(self, data: str) -> None:
        if any(placeholder in data for placeholder in _PLACEHOLDERS):
            raise ValueError("Email placeholders cannot be hidden in a comment")
        # Outlook conditional comments contain rendered HTML in some clients. Validate
        # their nested tags too, without rewriting the conditional markup.
        if "<" in data:
            nested = _Validator()
            nested.feed(data)
            nested.close()


def validate_email_html(value: str, content_format: ContentFormat | None = None) -> None:
    if not value.strip():
        raise ValueError("Email HTML must not be empty")
    if value.count(FOOTER_PLACEHOLDER) > 1:
        raise ValueError("Email HTML may contain only one footer placeholder")
    _validate_template_syntax(value, _PLACEHOLDERS)
    detected = "document" if is_html_document(value) else "fragment"
    if content_format is not None and content_format != detected:
        raise ValueError(f"Email HTML is a {detected}, not the specified {content_format}")
    parser = _Validator(document=detected == "document")
    parser.feed(value)
    parser.close()
    # Counting accepted data tokens also rejects markers hidden in tag/attribute names,
    # declarations or processing instructions, including malformed HTML. Substitution
    # is therefore safe as text while preserving the authored document byte for byte.
    if any(parser.body_placeholders[placeholder] != value.count(placeholder) for placeholder in _PLACEHOLDERS):
        raise ValueError("Email placeholders must be literal markers in visible email body text")
    if detected == "document" and any(
        parser.open_counts.get(tag) != 1 or parser.close_counts.get(tag) != 1
        for tag in ("html", "body")
    ):
        raise ValueError("A complete email document needs exactly one html and body element with closing tags")


def personalize_content(html_body: str, text_body: str, username: str | None = None) -> tuple[str, str]:
    """Render one recipient independently; never mutate the shared campaign content."""
    name = normalize_username(username) or "there"
    validate_email_html(html_body)
    validate_email_text(text_body)
    return (
        html_body.replace(USERNAME_PLACEHOLDER, html.escape(name, quote=True)),
        text_body.replace(USERNAME_PLACEHOLDER, name),
    )


class _PlainText(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.hidden: list[str] = []
        self.links: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"head", "style", "script", "title"}:
            self.hidden.append(tag)
        if self.hidden:
            return
        attributes = dict(attrs)
        if tag in _BLOCK_TAGS:
            self.parts.append("\n")
        if tag == "li":
            self.parts.append("• ")
        if tag in {"td", "th"}:
            self.parts.append(" ")
        if tag == "a":
            self.links.append(attributes.get("href") or "")
        if tag == "img" and attributes.get("alt"):
            self.parts.append(attributes["alt"] or "")

    def handle_endtag(self, tag: str) -> None:
        if tag in self.hidden:
            self.hidden.remove(tag)
            return
        if self.hidden:
            return
        if tag == "a" and self.links:
            url = self.links.pop()
            if url and not url.startswith("#"):
                self.parts.append(f" ({url})")
        if tag in _BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.parts.append(re.sub(r"\s+", " ", data))


def html_to_text(value: str) -> str:
    parser = _PlainText()
    parser.feed(value.replace(FOOTER_PLACEHOLDER, ""))
    parser.close()
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in "".join(parser.parts).splitlines()]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def insert_footer(document: str, footer: str) -> str:
    """Preserve the caller's complete document, styles and doctype byte for byte elsewhere."""
    if FOOTER_PLACEHOLDER in document:
        return document.replace(FOOTER_PLACEHOLDER, footer)
    parser = _Validator(document=True)
    parser.feed(document)
    parser.close()
    if parser.body_end is None:
        raise ValueError("Complete email document has no closing body element")
    line, column = parser.body_end
    # HTMLParser counts LF characters, not every separator recognized by str.splitlines.
    index = sum(len(value) + 1 for value in document.split("\n")[:line - 1]) + column
    return document[:index] + footer + "\n" + document[index:]
