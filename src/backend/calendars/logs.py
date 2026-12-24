"""Mask iCal and RSVP tokens in logs and Sentry events."""

import logging
import re
from datetime import timedelta
from typing import Any
from urllib.parse import unquote

from gunicorn.glogging import Logger

MASK = "***"

# A URL can hold these characters as they are or percent-encoded.
_SLASH = r"(?:/|%2f)"
_SEGMENT = r"(?:(?!%2f)[^/?#&\s])+"
_ICAL = "".join(f"(?:{char}|%{ord(char):x})" for char in "ical")

# /ical/<short_id>/<token>/<name>.ics
_ICAL_TOKEN = re.compile(
    rf"({_SLASH}{_ICAL}{_SLASH}+{_SEGMENT}{_SLASH}+){_SEGMENT}", re.IGNORECASE
)
# Match the t parameter in URLs and standalone query strings.
_RSVP_TOKEN = re.compile(
    r"((?:^|[?&]|%3f|%26)(?:t|%74)(?:=|%3d))[^&\s]+", re.IGNORECASE
)

# urlsplit() removes these characters and line feeds. Keep the line feeds,
# because a traceback needs them.
_IGNORED_IN_URL = str.maketrans("", "", "\t\r")

# Sentry can store the route parameters and the form fields without their URL.
_TOKEN_KEYS = {"t", "token"}
_LINK_ROUTES = ("/ical/", "/rsvp/")


def mask_link_tokens(text: str) -> str:
    """Remove tabs and carriage returns, and mask iCal and RSVP tokens."""
    text = _ICAL_TOKEN.sub(rf"\g<1>{MASK}", text.translate(_IGNORED_IN_URL))
    return _RSVP_TOKEN.sub(rf"\g<1>{MASK}", text)


class MaskingFormatter(logging.Formatter):
    """Formatter that masks link tokens in the message and the traceback."""

    def format(self, record: logging.LogRecord) -> str:
        """Format the record, then mask the link tokens."""
        return mask_link_tokens(super().format(record))


class MaskingWrapper(logging.Formatter):
    """Formatter that masks link tokens in the output of another formatter."""

    def __init__(self, formatter: logging.Formatter) -> None:
        super().__init__()
        self.formatter = formatter

    def format(self, record: logging.LogRecord) -> str:
        """Format the record, then mask the link tokens."""
        return mask_link_tokens(self.formatter.format(record))


class GunicornLogger(Logger):
    """Gunicorn logger that masks link tokens in the access and error logs."""

    def setup(self, cfg: Any) -> None:
        """Wrap the formatters of the Gunicorn error handlers to mask link tokens."""
        super().setup(cfg)
        # Syslog and a custom log configuration have their own handlers.
        for handler in self.error_log.handlers:
            handler.setFormatter(
                MaskingWrapper(handler.formatter or logging.Formatter())
            )

    def atoms(
        self, resp: Any, req: Any, environ: dict[str, Any], request_time: timedelta
    ) -> dict[str, Any]:
        """Mask link tokens in the string values of the access log."""
        atoms = super().atoms(resp, req, environ, request_time)
        return {
            key: mask_link_tokens(value.replace("\n", ""))
            if isinstance(value, str)
            else value
            for key, value in atoms.items()
        }


def _mask_event_value(value: Any, keep_frame_vars: bool) -> Any:
    """Mask tokens in the keys and values of a Sentry event, at each level."""
    if isinstance(value, str):
        return mask_link_tokens(value)

    if isinstance(value, list):
        return [_mask_event_value(item, keep_frame_vars) for item in value]

    if not isinstance(value, dict):
        return value

    result = {}
    for key, item in value.items():
        if key == "vars" and not keep_frame_vars:
            continue

        masked_key = mask_link_tokens(key)
        if key.lower() in _TOKEN_KEYS:
            result[masked_key] = MASK
        else:
            result[masked_key] = _mask_event_value(item, keep_frame_vars)

    return result


def mask_sentry_event(event: dict[str, Any], _hint: dict[str, Any]) -> dict[str, Any]:
    """Mask link tokens in a Sentry event or transaction.

    Remove the frame variables of iCal and RSVP requests, because they can
    contain tokens with other names.
    """
    url = unquote(event.get("request", {}).get("url", ""))
    transaction = event.get("transaction") or ""
    is_link = any(route in transaction or route in url for route in _LINK_ROUTES)
    return _mask_event_value(event, keep_frame_vars=not is_link)
