"""Helpers that mask the secret tokens of public links in logs and Sentry events."""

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
# /rsvp/?t=<token>. A query string without its path starts with the parameter.
_RSVP_TOKEN = re.compile(
    r"((?:^|[?&]|%3f|%26)(?:t|%74)(?:=|%3d))[^&\s]+", re.IGNORECASE
)

# urllib.parse.urlsplit() removes these characters before the URL is routed.
# It also removes the line breaks, but a traceback needs them.
_IGNORED_IN_URL = str.maketrans("", "", "\t\r")

# Sentry can store the route parameters and the form fields without their URL.
_TOKEN_KEYS = {"t", "token"}
_LINK_ROUTES = ("/ical/", "/rsvp/")


def mask_link_tokens(text: str) -> str:
    """Replace the iCal and RSVP link tokens in the text with a mask."""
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
        """Keep the formatter that writes the record."""
        super().__init__()
        self.formatter = formatter

    def format(self, record: logging.LogRecord) -> str:
        """Format the record, then mask the link tokens."""
        return mask_link_tokens(self.formatter.format(record))


class GunicornLogger(Logger):
    """Gunicorn logger that masks link tokens in the access and error logs."""

    def setup(self, cfg: Any) -> None:
        """Mask the output of all the error log handlers."""
        super().setup(cfg)
        # Syslog and a custom log configuration have their own handlers.
        for handler in self.error_log.handlers:
            handler.setFormatter(
                MaskingWrapper(handler.formatter or logging.Formatter())
            )

    def atoms(
        self, resp: Any, req: Any, environ: dict[str, Any], request_time: timedelta
    ) -> dict[str, Any]:
        """Mask link tokens in all the values that a log format can use."""
        atoms = super().atoms(resp, req, environ, request_time)
        return {
            key: mask_link_tokens(value.replace("\n", ""))
            if isinstance(value, str)
            else value
            for key, value in atoms.items()
        }


def _mask_event_value(value: Any, keep_frame_vars: bool) -> Any:
    """Mask the link tokens in a value and in all the values that it contains."""
    if isinstance(value, str):
        return mask_link_tokens(value)
    if isinstance(value, dict):
        return {
            mask_link_tokens(key): MASK
            if key.lower() in _TOKEN_KEYS
            else _mask_event_value(item, keep_frame_vars)
            for key, item in value.items()
            if keep_frame_vars or key != "vars"
        }
    if isinstance(value, list):
        return [_mask_event_value(item, keep_frame_vars) for item in value]
    return value


def mask_sentry_event(event: dict[str, Any], _hint: dict[str, Any]) -> dict[str, Any]:
    """Mask the link tokens in a serialized Sentry event or transaction.

    The frame variables of a link route can hold the token in any form, thus
    the event of such a route does not keep them. The SDK drops the event if
    this function raises an exception.
    """
    url = event.get("request", {}).get("url", "")
    route = f"{event.get('transaction')} {unquote(url)}"
    keep_frame_vars = not any(prefix in route for prefix in _LINK_ROUTES)
    return _mask_event_value(event, keep_frame_vars)
