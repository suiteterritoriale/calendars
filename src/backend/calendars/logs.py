"""Mask iCal and RSVP tokens in logs and Sentry events."""

import copy
import logging
import re
from datetime import timedelta
from typing import Any

from gunicorn.glogging import Logger

MASK = "***"

# A URL can hold these characters as they are or percent-encoded.
_SLASH = r"(?:/|%2f)"
_SEGMENT = r"(?:(?!%2f)[\w%-])+"
_ICAL = "".join(f"(?:{char}|%{ord(char):x})" for char in "ical")

# /ical/<short_id>/<token>/<name>.ics
_ICAL_TOKEN = re.compile(
    rf"({_SLASH}{_ICAL}{_SLASH}+{_SEGMENT}{_SLASH}+){_SEGMENT}", re.IGNORECASE
)
# Match the t parameter in URLs and standalone query strings. The match stops at
# quotes and braces, so that a JSON log stays valid.
_RSVP_TOKEN = re.compile(
    r"((?:^|[?&]|%3f|%26)(?:t|%74)(?:=|%3d))[\w%:=.~+-]+", re.IGNORECASE
)

# urlsplit() removes these characters and line feeds. Keep the line feeds,
# because a traceback needs them.
_IGNORED_IN_URL = str.maketrans("", "", "\t\r")

# Sentry can store the route parameters and the form fields without their URL.
_TOKEN_KEYS = {"t", "token"}


def mask_link_tokens(text: str) -> str:
    """Remove tabs and carriage returns, and mask iCal and RSVP tokens."""
    text = _ICAL_TOKEN.sub(rf"\g<1>{MASK}", text.translate(_IGNORED_IN_URL))
    return _RSVP_TOKEN.sub(rf"\g<1>{MASK}", text)


def _mask_message(record: logging.LogRecord) -> logging.LogRecord:
    """Return a copy of the record with a masked message and no arguments."""
    masked = copy.copy(record)
    masked.msg = mask_link_tokens(record.getMessage())
    masked.args = None
    return masked


class MaskingFormatter(logging.Formatter):
    """Formatter that masks link tokens in the message and the traceback."""

    def format(self, record: logging.LogRecord) -> str:
        """Mask the message, format the record, then mask the traceback."""
        return mask_link_tokens(super().format(_mask_message(record)))


class MaskingWrapper(logging.Formatter):
    """Formatter that masks link tokens in the output of another formatter."""

    def __init__(self, formatter: logging.Formatter) -> None:
        super().__init__()
        self.formatter = formatter

    def format(self, record: logging.LogRecord) -> str:
        """Mask the message, format the record, then mask the traceback."""
        return mask_link_tokens(self.formatter.format(_mask_message(record)))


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


def _mask_event_value(value: Any) -> Any:
    """Mask tokens in the keys and values of a Sentry event, at each level."""
    if isinstance(value, str):
        return mask_link_tokens(value)

    if isinstance(value, list):
        return [_mask_event_value(item) for item in value]

    if not isinstance(value, dict):
        return value

    result = {}
    for key, item in value.items():
        masked_key = mask_link_tokens(key)
        if key.lower() in _TOKEN_KEYS:
            result[masked_key] = MASK
        else:
            result[masked_key] = _mask_event_value(item)

    return result


def mask_sentry_event(event: dict[str, Any], _hint: dict[str, Any]) -> dict[str, Any]:
    """Mask link tokens in a Sentry event or transaction.

    Remove the parameters of a log message that contains a token, because a
    parameter can be a token without its URL.
    """
    masked = _mask_event_value(event)
    formatted = (event.get("logentry") or {}).get("formatted") or ""
    if mask_link_tokens(formatted) != formatted:
        masked["logentry"].pop("params", None)
    return masked
