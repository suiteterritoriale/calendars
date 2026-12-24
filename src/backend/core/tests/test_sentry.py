"""Tests for the masking of link tokens in the Sentry events."""

import json
import logging
from unittest import mock

from django.core.handlers.wsgi import WSGIHandler
from django.test import RequestFactory
from django.urls import reverse

import pytest
import sentry_sdk
from sentry_sdk.transport import Transport

from core import factories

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


@pytest.mark.parametrize(
    ("message", "param"),
    [
        ("Failure for %s", REFERER),
        ("Failure for /rsvp/?t=%s", TOKEN),
        ("Failure for /ical/Ab_1-x/%s/team.ics", TOKEN),
    ],
)
def test_sentry_log_event_has_no_link_token(transport, message, param):
    """An error log with a token does not keep its parameters."""
    logging.getLogger("core").error(message, param)

    assert TOKEN not in transport.content()
    logentry = transport.payloads("event")[0]["logentry"]
    assert "***" in logentry["formatted"]
    assert "params" not in logentry


def test_sentry_log_event_keeps_other_parameters(transport):
    """An error log without a token keeps its parameters."""
    logging.getLogger("core").error("Failure for %s", "work")

    logentry = transport.payloads("event")[0]["logentry"]
    assert logentry["formatted"] == "Failure for work"
    assert logentry["params"] == ["work"]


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


@pytest.mark.django_db
def test_sentry_event_has_no_rotated_token(transport, client):
    """A failure after a token rotation does not send the new credentials."""
    client.force_login(factories.UserFactory(is_staff=True, is_superuser=True))
    channel = factories.ChannelFactory()
    with (
        mock.patch("core.admin.secrets.token_urlsafe", return_value=TOKEN),
        mock.patch("core.admin.TemplateResponse", side_effect=RuntimeError("Failure")),
        pytest.raises(RuntimeError),
    ):
        client.post(
            reverse("admin:core_channel_changelist"),
            {"action": "regenerate_tokens", "_selected_action": str(channel.pk)},
        )

    channel.refresh_from_db()
    assert channel.verify_token(TOKEN)
    assert TOKEN not in transport.content()
    exception = transport.payloads("event")[0]["exception"]["values"][-1]
    functions = [frame["function"] for frame in exception["stacktrace"]["frames"]]
    assert "regenerate_tokens" in functions
    assert all("vars" not in frame for frame in exception["stacktrace"]["frames"])


def test_sentry_does_not_send_an_event_that_it_cannot_mask(transport):
    """The SDK drops the event if the mask fails."""
    with mock.patch("calendars.logs.mask_link_tokens", side_effect=ValueError):
        sentry_sdk.capture_message(f"Open {REFERER}")

    assert transport.envelopes == []
