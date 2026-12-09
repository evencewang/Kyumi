"""Strict, address-free parsing of optional SMTP recipient restrictions."""

from email.errors import HeaderParseError
from email.headerregistry import Address


def normalize_mailbox(value: str) -> str:
    """Accept one bare mailbox, never a display name, group, or address list."""
    normalized = value.lower()
    if not normalized or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in normalized):
        raise ValueError("SMTP recipients must be single mailbox addresses")
    try:
        address = Address(addr_spec=normalized)
    except (HeaderParseError, ValueError):
        raise ValueError("SMTP recipients must be single mailbox addresses") from None
    if not address.username or not address.domain or "." not in address.domain or address.addr_spec.lower() != normalized:
        raise ValueError("SMTP recipients must be single mailbox addresses")
    return normalized


def parse_smtp_recipients(value: str) -> frozenset[str] | None:
    """Unset/empty preserves existing delivery; an explicit list must be valid."""
    if value == "":
        return None
    try:
        return frozenset(normalize_mailbox(item) for item in value.split(","))
    except ValueError:
        raise RuntimeError("KYUMI_SMTP_ALLOWED_RECIPIENTS must be comma-separated single mailbox addresses") from None
