"""Logging helpers that mask the secret tokens of public links."""

import logging
import re
from datetime import timedelta
from typing import Any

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
_IGNORED_IN_URL = str.maketrans("", "", "\t\r\n")
# A traceback needs its line breaks.
_IGNORED_IN_LOG = str.maketrans("", "", "\t\r")


def mask_link_tokens(text: str) -> str:
    """Replace the iCal and RSVP link tokens in the text with a mask."""
    text = _ICAL_TOKEN.sub(rf"\g<1>{MASK}", text)
    return _RSVP_TOKEN.sub(rf"\g<1>{MASK}", text)


class MaskingFormatter(logging.Formatter):
    """Formatter that masks link tokens in the message and the traceback."""

    def format(self, record: logging.LogRecord) -> str:
        """Format the record, then mask the link tokens."""
        return mask_link_tokens(super().format(record).translate(_IGNORED_IN_LOG))


class GunicornLogger(Logger):
    """Gunicorn logger that masks link tokens in the access and error logs."""

    def setup(self, cfg: Any) -> None:
        """Use the masking formatter for the error log."""
        super().setup(cfg)
        self._get_gunicorn_handler(self.error_log).setFormatter(
            MaskingFormatter(self.error_fmt, self.datefmt)
        )

    def atoms(
        self, resp: Any, req: Any, environ: dict[str, Any], request_time: timedelta
    ) -> dict[str, Any]:
        """Mask link tokens in all the values that a log format can use."""
        atoms = super().atoms(resp, req, environ, request_time)
        return {
            key: mask_link_tokens(value.translate(_IGNORED_IN_URL))
            if isinstance(value, str)
            else value
            for key, value in atoms.items()
        }
