"""Tests for the masking of link tokens in the Sentry events."""

import json
import logging
from unittest import mock

from django.core.handlers.wsgi import WSGIHandler
from django.test import RequestFactory

import pytest
import sentry_sdk
from sentry_sdk.transport import Transport

from calendars.logs import mask_sentry_event
from calendars.settings import Base

TOKEN = "S3cret-Token_abc"
REFERER = f"https://cal.example.com/rsvp/?lang=fr&t={TOKEN}"


class MemoryTransport(Transport):
    """Transport that keeps the envelopes."""

    def __init__(self, options=None):
        super().__init__(options)
        self.envelopes = []

    def capture_envelope(self, envelope):
        """Keep the envelope."""
        self.envelopes.append(envelope)

    def payloads(self, item_type):
        """Return the payloads of the items that have the given type."""
        return [
            item.payload.json
            for envelope in self.envelopes
            for item in envelope.items
            if item.type == item_type
        ]

    def content(self):
        """Return the serialized envelopes as text."""
        return b"".join(envelope.serialize() for envelope in self.envelopes).decode()


@pytest.fixture(name="transport")
def fixture_transport(monkeypatch):
    """Start Sentry from the project settings, with tracing and a memory transport."""
    transport = MemoryTransport()
    init = sentry_sdk.init

    def init_with_transport(**options):
        return init(
            **options,
            transport=transport,
            traces_sample_rate=1.0,
            auto_enabling_integrations=False,
        )

    class TestSettings(Base):
        """Fake test settings."""

        SENTRY_DSN = "https://key@sentry.test/123"

    monkeypatch.setattr(sentry_sdk, "init", init_with_transport)
    with sentry_sdk.isolation_scope():
        TestSettings().post_setup()
        yield transport
    sentry_sdk.get_global_scope().set_client(None)


def _call(request):
    """Send the request through the WSGI handler, as a server does."""
    request.environ["HTTP_REFERER"] = REFERER
    response = WSGIHandler()(request.environ, lambda *args: None)
    list(response)
    response.close()


def _fail(*args, **_kwargs):
    """Write a breadcrumb, then raise an exception that contains the link."""
    logging.getLogger("core").info("Open %s", REFERER, extra={"token": TOKEN})
    raise RuntimeError(f"Failure for {REFERER}")


def _request(route):
    """Build a request that contains the token for the route."""
    factory = RequestFactory()
    if route == "ical":
        return factory.get(f"/ical/Ab_1-x/{TOKEN}/team.ics")
    if route == "rsvp-get":
        return factory.get(f"/rsvp/?lang=fr&t={TOKEN}")
    if route == "rsvp-json":
        return factory.post(
            "/rsvp/", json.dumps({"t": TOKEN}), content_type="application/json"
        )
    return factory.post("/rsvp/", {"token": TOKEN, "lang": "fr"})


@pytest.mark.django_db
@pytest.mark.parametrize("route", ["ical", "rsvp-get", "rsvp-post", "rsvp-json"])
def test_sentry_event_has_no_link_token(transport, route):
    """Events and transactions keep the diagnostic data, but not the tokens."""
    with (
        mock.patch("core.api.viewsets_ical.urlsafe_to_uuid", _fail),
        mock.patch("core.api.viewsets_rsvp._validate_and_render_error", _fail),
    ):
        _call(_request(route))

    assert TOKEN not in transport.content()

    event = transport.payloads("event")[0]
    transaction = transport.payloads("transaction")[0]
    exception = event["exception"]["values"][-1]
    crumbs = [crumb["message"] for crumb in event["breadcrumbs"]["values"]]
    masked_referer = "https://cal.example.com/rsvp/?lang=fr&t=***"
    assert exception["type"] == "RuntimeError"
    assert exception["value"] == f"Failure for {masked_referer}"
    assert exception["stacktrace"]["frames"][-1]["function"] == "_fail"
    assert f"Open {masked_referer}" in crumbs
    for item in (event, transaction):
        assert item["request"]["headers"]["Referer"] == masked_referer
        assert item["transaction"].startswith(f"/{route[:4]}/")

    if route == "ical":
        assert event["request"]["url"].endswith("/ical/Ab_1-x/***/team.ics")
    if route == "rsvp-get":
        assert event["request"]["query_string"] == "lang=fr&t=***"
    if route == "rsvp-post":
        assert event["request"]["data"] == {"token": "***", "lang": "fr"}


def test_sentry_log_event_has_no_link_token(transport):
    """An error log keeps its template, and the token is not in its parameters."""
    logging.getLogger("core").error("Failure for %s", REFERER)

    assert TOKEN not in transport.content()
    logentry = transport.payloads("event")[0]["logentry"]
    assert logentry["message"] == "Failure for %s"


@pytest.mark.parametrize(
    "url",
    [
        f"/ic\tal/Ab_1-x/{TOKEN}/team.ics",
        f"/ical%2FAb_1-x%2F{TOKEN}%2Fteam.ics",
        "/rsvp/?%74=S3cret-\tToken_abc",
    ],
)
def test_sentry_event_masks_other_url_forms(transport, url):
    """The mask applies to the URL forms that the routes accept."""
    sentry_sdk.capture_message(f"Open {url}")

    assert "Token_abc" not in transport.content()
    assert "***" in transport.payloads("event")[0]["message"]


def test_sentry_event_masks_keys():
    """The mask applies to a field name that contains a link."""
    event = {"request": {"data": {REFERER: "x", "lang": "fr"}}}

    assert mask_sentry_event(event, {})["request"]["data"] == {
        "https://cal.example.com/rsvp/?lang=fr&t=***": "x",
        "lang": "fr",
    }


def test_sentry_event_keeps_frame_variables_of_other_routes():
    """Only the events of the link routes lose their frame variables."""
    frame = {"function": "get", "vars": {"token": TOKEN, "limit": "10"}}
    event = {
        "transaction": "/api/v1.0/calendars/",
        "request": {"url": "http://testserver/api/v1.0/calendars/"},
        "exception": {"values": [{"stacktrace": {"frames": [frame]}}]},
    }

    result = mask_sentry_event(event, {})

    masked = result["exception"]["values"][0]["stacktrace"]["frames"][0]
    assert masked == {"function": "get", "vars": {"token": "***", "limit": "10"}}


def test_sentry_does_not_send_an_event_that_it_cannot_mask(transport):
    """The SDK drops the event if the mask fails."""
    with mock.patch("calendars.logs.mask_link_tokens", side_effect=ValueError):
        sentry_sdk.capture_message(f"Open {REFERER}")

    assert transport.envelopes == []
