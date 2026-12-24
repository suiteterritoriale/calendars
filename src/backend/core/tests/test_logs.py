"""Tests for the masking of link tokens in the logs."""

import io
import json
import logging
import logging.handlers
import runpy
import subprocess
import sys
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib.parse import parse_qs, quote

from django.conf import settings
from django.core.signing import TimestampSigner
from django.urls import resolve

import pytest
from gunicorn.config import Config
from gunicorn.util import split_request_uri, unquote_to_wsgi_str

from calendars.logs import (
    GunicornLogger,
    MaskingFormatter,
    MaskingWrapper,
    mask_link_tokens,
)

TOKEN = "S3cret-Token_abc"
ENCODED_TOKEN = "S3cret%2DToken%5Fabc"
ALL_ATOMS = " ".join(
    f"%({name})s"
    for name in ("r", "U", "q", "f", "{raw_uri}e", "{referer}i", "{location}o")
)


@pytest.fixture(name="gunicorn_cfg")
def fixture_gunicorn_cfg():
    """Load the project configuration file into a Gunicorn config."""
    cfg = Config()
    values = runpy.run_path(str(Path(settings.BASE_DIR) / "gunicorn.conf.py"))
    for key, value in values.items():
        if key in cfg.settings:
            cfg.set(key, value)
    return cfg


def _remove_handlers(logger):
    """Remove the handlers of the logger and close the syslog sockets."""
    for log in (logger.error_log, logger.access_log):
        for handler in log.handlers[:]:
            log.removeHandler(handler)
            if isinstance(handler, logging.handlers.SysLogHandler):
                handler.close()


@pytest.fixture(name="gunicorn_logger")
def fixture_gunicorn_logger(gunicorn_cfg):
    """Build the configured logger, then remove its handlers."""
    logger = gunicorn_cfg.logger_class(gunicorn_cfg)
    yield logger
    _remove_handlers(logger)


def _capture(log):
    """Send the first handler of the log to a buffer."""
    stream = io.StringIO()
    log.handlers[0].setStream(stream)
    return stream


def _access_line(logger, uri, referer="-"):
    """Return the access line that Gunicorn writes for the URI."""
    stream = _capture(logger.access_log)
    parts = split_request_uri(uri)
    environ = {
        "REQUEST_METHOD": "GET",
        "RAW_URI": uri,
        "PATH_INFO": unquote_to_wsgi_str(parts.path),
        "QUERY_STRING": parts.query,
        "SERVER_PROTOCOL": "HTTP/1.1",
        "HTTP_REFERER": referer,
    }
    resp = SimpleNamespace(status="200 OK", sent=12, headers=[("Location", uri)])
    req = SimpleNamespace(headers=[("REFERER", referer)])
    logger.access(resp, req, environ, timedelta(0))
    return stream.getvalue()


def test_logs_gunicorn_conf_uses_masking_logger(gunicorn_cfg):
    """The configuration file selects the logger that masks tokens."""
    assert gunicorn_cfg.logger_class is GunicornLogger


def test_logs_access_ical_default_format(gunicorn_logger):
    """The access line keeps the method, the route, the short ID and the status."""
    line = _access_line(gunicorn_logger, f"/ical/Ab_1-x/{TOKEN}/team.ics")

    assert '"GET /ical/Ab_1-x/***/team.ics HTTP/1.1" 200 12' in line
    assert TOKEN not in line


def test_logs_access_rsvp_default_format(gunicorn_logger):
    """The access line masks the token in the query string and the Referer."""
    line = _access_line(
        gunicorn_logger,
        f"/rsvp/?t={TOKEN}",
        referer=f"https://cal.example.com/rsvp/?t={TOKEN}",
    )

    assert '"GET /rsvp/?t=*** HTTP/1.1" 200 12' in line
    assert '"https://cal.example.com/rsvp/?t=***"' in line
    assert TOKEN not in line


@pytest.mark.parametrize(
    "uri",
    [
        f"/ical/Ab_1-x/{TOKEN}/team.ics",
        f"/ical/Ab_1-x/{TOKEN}/team.ics?download=1",
        f"/ical/Ab_1-x/{ENCODED_TOKEN}/team.ics",
        f"/%69%63%61%6C/Ab_1-x/{TOKEN}/team.ics",
        f"/ical%2FAb_1-x%2f{TOKEN}%2Fteam%2Eics",
        f"/ic\tal/Ab_1-x/{TOKEN}/team.ics",
        f"/ic\nal/Ab_1-x/{TOKEN}/team.ics",
        f"http://cal.example.com/ical/Ab_1-x/{TOKEN}/team.ics",
    ],
)
def test_logs_access_ical_url_forms(gunicorn_cfg, gunicorn_logger, uri):
    """Each URL form that matches the iCal route is masked in all the fields."""
    match = resolve(unquote_to_wsgi_str(split_request_uri(uri).path))
    assert match.url_name == "ical-export"
    assert match.kwargs["token"] == TOKEN

    gunicorn_cfg.set("access_log_format", ALL_ATOMS)
    line = _access_line(gunicorn_logger, uri, referer=uri)

    assert "Ab_1-x" in line
    assert TOKEN not in line
    assert ENCODED_TOKEN not in line


@pytest.mark.parametrize(
    "uri",
    [
        f"/rsvp/?t={TOKEN}",
        f"/rsvp/?t={ENCODED_TOKEN}",
        f"/rsvp/?%74={TOKEN}",
        f"/rsvp/?lang=fr&t={TOKEN}&x=1",
        f"/rsvp/?t=first&t={TOKEN}",
        f"/rsvp/?&t={TOKEN}#top",
        f"/%72svp/?t={TOKEN}",
        "/rsvp/?t=S3cret-\tToken_abc&lang=fr",
        f"http://cal.example.com/rsvp/?t={TOKEN}",
    ],
)
def test_logs_access_rsvp_url_forms(gunicorn_cfg, gunicorn_logger, uri):
    """Each query string that gives the RSVP token is masked in all the fields."""
    parts = split_request_uri(uri)
    assert resolve(unquote_to_wsgi_str(parts.path)).url_name == "rsvp"
    assert parse_qs(parts.query)["t"][-1] == TOKEN

    gunicorn_cfg.set("access_log_format", ALL_ATOMS)
    line = _access_line(gunicorn_logger, uri, referer=uri)

    assert "S3cret" not in line
    assert "Token" not in line


@pytest.mark.parametrize(
    "text",
    [
        "/api/v1.0/calendars/?limit=10&start=2026-01-01",
        "/caldav/calendars/users/a@example.com/work/event.ics",
        "/rsvp/",
        "/ical/Ab_1-x",
        "https://cal.example.com/?format=t",
    ],
)
def test_logs_mask_keeps_other_urls(text):
    """A URL without a token pattern does not change."""
    assert mask_link_tokens(text) == text


def test_logs_mask_signed_token():
    """The mask replaces all of a signed RSVP token."""
    token = TimestampSigner(salt="rsvp").sign_object({"email": "a@example.com"})

    assert mask_link_tokens(f"/rsvp/?t={token}") == "/rsvp/?t=***"
    assert mask_link_tokens(f"/rsvp/?t={quote(token)}") == "/rsvp/?t=***"


def test_logs_mask_keeps_other_parameters():
    """The mask replaces only the value of the token parameter."""
    text = f"/rsvp/?lang=fr&t={TOKEN}&x=1"
    assert mask_link_tokens(text) == "/rsvp/?lang=fr&t=***&x=1"


@pytest.mark.parametrize("route", ["ical", "ic\tal"])
def test_logs_gunicorn_error_log(gunicorn_logger, route):
    """The Gunicorn error log masks tokens in the message and the traceback."""
    stream = _capture(gunicorn_logger.error_log)
    uri = f"/{route}/Ab_1-x/{TOKEN}/team.ics"
    try:
        raise ValueError(uri)
    except ValueError:
        gunicorn_logger.exception("Error handling request %s", uri)

    assert "Error handling request /ical/Ab_1-x/***/team.ics" in stream.getvalue()
    assert "ValueError: /ical/Ab_1-x/***/team.ics" in stream.getvalue()
    assert TOKEN not in stream.getvalue()


def _error_lines(logger):
    """Return the line that each error log handler writes for a link."""
    record = logging.makeLogRecord({"msg": f"Error /ical/Ab_1-x/{TOKEN}/team.ics"})
    return [handler.format(record) for handler in logger.error_log.handlers]


def test_logs_gunicorn_syslog_error_handler(gunicorn_cfg):
    """The syslog handler masks tokens and keeps its prefix."""
    gunicorn_cfg.set("syslog", True)
    gunicorn_cfg.set("syslog_addr", "udp://127.0.0.1:9")
    gunicorn_cfg.set("syslog_prefix", "calendars")
    logger = GunicornLogger(gunicorn_cfg)
    lines = _error_lines(logger)
    _remove_handlers(logger)

    assert all("Error /ical/Ab_1-x/***/team.ics" in line for line in lines)
    assert any(line.startswith("gunicorn.calendars.error: ") for line in lines)


@pytest.mark.parametrize(
    ("handlers", "expected"),
    [
        ([], []),
        ([logging.StreamHandler()], ["Error /ical/Ab_1-x/***/team.ics"]),
    ],
)
def test_logs_gunicorn_custom_log_configuration(gunicorn_cfg, handlers, expected):
    """The mask applies to the handlers of a custom log configuration."""
    gunicorn_cfg.set("logconfig_dict", {"version": 1})

    def replace_handlers(_config):
        logging.getLogger("gunicorn.error").handlers[:] = handlers

    with mock.patch("gunicorn.glogging.dictConfig", replace_handlers):
        logger = GunicornLogger(gunicorn_cfg)
    lines = _error_lines(logger)
    _remove_handlers(logger)

    assert lines == expected


class JsonFormatter(logging.Formatter):
    """Formatter that writes a record as JSON."""

    def format(self, record):
        """Return the message, its arguments and the level."""
        return json.dumps(
            {
                "message": record.getMessage(),
                "args": record.args,
                "level": record.levelname,
            }
        )


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        (f"/rsvp/?t={TOKEN}", "/rsvp/?t=***"),
        (f"t={TOKEN}", "t=***"),
        (f"/ical/Ab_1-x/{TOKEN}", "/ical/Ab_1-x/***"),
        (f"/ic\tal/Ab_1-x/{TOKEN}/team.ics", "/ical/Ab_1-x/***/team.ics"),
    ],
)
def test_logs_mask_keeps_json_valid(message, expected):
    """A JSON log stays valid and keeps all its fields."""
    record = logging.makeLogRecord(
        {"msg": "%s", "args": (message,), "levelname": "ERROR"}
    )

    line = MaskingWrapper(JsonFormatter()).format(record)

    assert json.loads(line) == {"message": expected, "args": None, "level": "ERROR"}
    assert record.args == (message,)


def test_logs_mask_stops_at_json_delimiters():
    """The mask of serialized text does not remove the JSON delimiters."""
    text = json.dumps({"url": f"/rsvp/?t={TOKEN}", "feed": f"/ical/a/{TOKEN}"})
    assert json.loads(mask_link_tokens(text)) == {
        "url": "/rsvp/?t=***",
        "feed": "/ical/a/***",
    }


def test_logs_mask_standalone_query_string():
    """The mask applies to a query string that comes after a log prefix."""
    formatter = MaskingFormatter("{name} {levelname} {message}", style="{")
    record = logging.makeLogRecord(
        {"name": "core", "levelname": "INFO", "msg": f"t={TOKEN}&lang=fr"}
    )

    assert formatter.format(record) == "core INFO t=***&lang=fr"


DJANGO_LOG_SCRIPT = """
import logging, sys
import configurations
configurations.setup()
from django.conf import settings
from django.core.handlers.wsgi import WSGIHandler
from django.test import RequestFactory
import calendars.urls  # DEBUG adds development routes at import time.
settings.DEBUG = True
settings.ALLOWED_HOSTS = ["testserver"]
path = sys.argv[1]
environ = RequestFactory().get(path).environ
list(WSGIHandler()(environ, lambda *args: None))
logging.getLogger("django.server").info(
    '"%s" %s %s', f"GET {path} HTTP/1.1", 404, 179, extra={"status_code": 404}
)
"""


def test_logs_django_complete_output():
    """With DEBUG, Django writes each line one time, without the token."""
    result = subprocess.run(
        [sys.executable, "-c", DJANGO_LOG_SCRIPT, f"/ical/0/{TOKEN}/team.ics"],
        cwd=settings.BASE_DIR,
        capture_output=True,
        text=True,
        check=True,
    )
    output = result.stdout + result.stderr

    assert TOKEN not in output
    assert output.count("/ical/0/") == 2
    assert "django.request WARNING Not Found: /ical/0/***/team.ics" in output
    assert 'django.server INFO "GET /ical/0/***/team.ics HTTP/1.1" 404 179' in output
