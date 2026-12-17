"""Client of the external API of Contacts."""
# pylint: disable=redefined-outer-name

import json
import logging
from types import SimpleNamespace
from unittest.mock import patch

from django.core.cache import cache
from django.test import override_settings

import pytest
import requests
import responses

from core.services.contacts import (
    AddressBookEntry,
    ContactsClient,
    ContactsRequestError,
    ContactsUnavailableError,
    is_contacts_enabled,
    is_reporting_enabled,
)
from core.services.contacts.client import (
    FAILURES_THRESHOLD,
    UNAVAILABLE_CACHE_KEY,
    ChannelAuth,
    TokenAuth,
)

API = "http://contacts.test/external_api/v1.0"

JEAN = {
    "@type": "Card",
    "uid": "urn:uuid:11111111-1111-1111-1111-111111111111",
    "kind": "individual",
    "name": {"full": "Jean Dupont"},
    "emails": {
        "e1": {"address": "jean@perso.example"},
        "e2": {"address": "jean.dupont@brigny.example", "pref": 1},
    },
    "numerique.gouv.fr:scope": "personal",
}
MAIRIE = {
    "@type": "Card",
    "uid": "urn:uuid:33333333-3333-3333-3333-333333333333",
    "kind": "org",
    "name": {"full": "Mairie de Brigny"},
    "emails": {"e1": {"address": "mairie@brigny.example"}},
    "numerique.gouv.fr:scope": "organization",
}
SERVICES = {
    "@type": "Card",
    "uid": "urn:uuid:22222222-2222-2222-2222-222222222222",
    "kind": "group",
    "name": {"full": "Services techniques"},
    "numerique.gouv.fr:scope": "organization",
    "numerique.gouv.fr:membersCount": 8,
}


@pytest.fixture(autouse=True)
def clear_cache():
    """Each test starts with Contacts deemed available."""
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def client():
    """A client calling Contacts through a channel."""
    return ContactsClient(
        "http://contacts.test/",
        ChannelAuth("channel-id", "secret", "agent@brigny.example"),
        2,
    )


def _token_client(session):
    """A client calling Contacts with the token of *session*."""
    request = SimpleNamespace(session=session)
    return ContactsClient("http://contacts.test", TokenAuth(request), 2)


class TestEntries:
    """JSContact cards become address book entries."""

    def test_person(self):
        """A person comes with every address, the preferred one first."""
        assert AddressBookEntry.from_card(JEAN) == AddressBookEntry(
            id="11111111-1111-1111-1111-111111111111",
            kind="individual",
            name="Jean Dupont",
            email="jean.dupont@brigny.example",
            emails=("jean.dupont@brigny.example", "jean@perso.example"),
        )

    def test_addresses_order(self):
        """The preferred addresses first, the others in the order of the card."""
        card = {
            **JEAN,
            "emails": {
                "e1": {"address": "c@brigny.example"},
                "e2": {"address": "b@brigny.example", "pref": 2},
                "e3": {"address": "d@brigny.example"},
                "e4": {"address": "a@brigny.example", "pref": 1},
            },
        }

        assert AddressBookEntry.from_card(card).emails == (
            "a@brigny.example",
            "b@brigny.example",
            "c@brigny.example",
            "d@brigny.example",
        )

    def test_address_listed_once(self):
        """An address the card holds twice, in another case, is listed once."""
        card = {
            **JEAN,
            "emails": {
                "e1": {"address": "Jean@Perso.example", "pref": 1},
                "e2": {"address": "jean@perso.example"},
                "e3": {"invalid": "entry"},
            },
        }

        entry = AddressBookEntry.from_card(card)

        assert entry.email == "Jean@Perso.example"
        assert entry.emails == ("Jean@Perso.example",)

    def test_group(self):
        """A group comes with the number of its members."""
        entry = AddressBookEntry.from_card(SERVICES)

        assert entry.kind == "group"
        assert entry.email is None
        assert not entry.emails
        assert entry.members_count == 8
        assert entry.scope == "organization"

    def test_organization(self):
        """An organization comes with its address, as a person."""
        assert AddressBookEntry.from_card(MAIRIE) == AddressBookEntry(
            id="33333333-3333-3333-3333-333333333333",
            kind="org",
            name="Mairie de Brigny",
            email="mairie@brigny.example",
            scope="organization",
            emails=("mairie@brigny.example",),
        )

    def test_first_address_without_preference(self):
        """Without a preferred address, the first one."""
        card = {
            **JEAN,
            "emails": {
                "e1": {"address": "jean@perso.example"},
                "e2": {"address": "jean.dupont@brigny.example"},
            },
        }

        assert AddressBookEntry.from_card(card).email == "jean@perso.example"

    def test_unknown_kind(self):
        """A card of another kind is left out."""
        assert AddressBookEntry.from_card({**JEAN, "kind": "location"}) is None


@responses.activate
def test_search_through_channel(client):
    """The channel names Calendars, the query names the user."""
    responses.get(
        f"{API}/search/",
        json={"results": [JEAN, MAIRIE, SERVICES, {"kind": "location"}]},
    )

    entries = client.search("dup", limit=7)

    assert [entry.kind for entry in entries] == ["individual", "org", "group"]
    sent = responses.calls[0].request
    assert sent.headers["X-Channel-Id"] == "channel-id"
    assert sent.headers["X-API-Key"] == "secret"
    assert "Authorization" not in sent.headers
    assert sent.params == {
        "q": "dup",
        "kind": "individual,org,group",
        "limit": "7",
        "on_behalf_of": "agent@brigny.example",
    }


@responses.activate
def test_search_with_the_user_token():
    """In token mode, Contacts sees the user's own token."""
    responses.get(f"{API}/search/", json={"results": [JEAN]})

    with patch("core.services.contacts.client.RefreshOIDCAccessToken") as refresh:
        refresh.return_value.process_request.return_value = None
        _token_client({"oidc_access_token": "user-token"}).search("dup")

    sent = responses.calls[0].request
    assert sent.headers["Authorization"] == "Bearer user-token"
    assert "on_behalf_of" not in sent.params


@responses.activate
def test_refused_token_is_renewed_once():
    """The session may still trust a token Contacts finds expired."""
    session = {"oidc_access_token": "old-token"}
    responses.get(f"{API}/search/", status=401)
    responses.get(f"{API}/search/", json={"results": [JEAN]})

    def refresh(request):
        if request.session.get("oidc_id_token_expiration") == 0:
            request.session["oidc_access_token"] = "new-token"

    with patch("core.services.contacts.client.RefreshOIDCAccessToken") as middleware:
        middleware.return_value.process_request.side_effect = refresh
        entries = _token_client(session).search("dup")

    assert len(entries) == 1
    assert [call.request.headers["Authorization"] for call in responses.calls] == [
        "Bearer old-token",
        "Bearer new-token",
    ]


def test_no_token_in_the_session():
    """Without a token, Contacts is not called at all."""
    with patch("core.services.contacts.client.RefreshOIDCAccessToken") as middleware:
        middleware.return_value.process_request.return_value = None
        with pytest.raises(ContactsUnavailableError):
            _token_client({}).search("dup")


@responses.activate
def test_failures_leave_contacts_alone(client, caplog):
    """Once it keeps failing, Contacts is no longer waited for."""
    responses.get(f"{API}/search/", body=requests.Timeout("http://x/?q=secret"))

    with caplog.at_level(logging.WARNING):
        for _ in range(FAILURES_THRESHOLD):
            with pytest.raises(ContactsUnavailableError):
                client.search("secret")

    assert cache.get(UNAVAILABLE_CACHE_KEY)
    with pytest.raises(ContactsUnavailableError):
        client.search("secret")
    assert len(responses.calls) == FAILURES_THRESHOLD
    # What the user typed stays out of the logs.
    assert "secret" not in caplog.text


@responses.activate
def test_server_errors_count_as_failures(client):
    """A failing Contacts is left alone like an unreachable one."""
    responses.get(f"{API}/search/", status=502)

    for _ in range(FAILURES_THRESHOLD):
        with pytest.raises(ContactsUnavailableError):
            client.search("dup")

    assert cache.get(UNAVAILABLE_CACHE_KEY)


@responses.activate
def test_refusal_is_not_an_outage(client):
    """A refused channel or token does not stop the calls of other users."""
    responses.get(f"{API}/search/", status=403)

    for _ in range(FAILURES_THRESHOLD):
        with pytest.raises(ContactsUnavailableError):
            client.search("dup")

    assert not cache.get(UNAVAILABLE_CACHE_KEY)


@pytest.mark.parametrize(
    "answer",
    [
        # Search results come under "results": a bare list is another shape.
        [JEAN],
        {"results": "nope"},
        {},
    ],
)
@responses.activate
def test_unexpected_answer(client, answer):
    """An answer of another shape is an unavailable Contacts, not a crash."""
    responses.get(f"{API}/search/", json=answer)

    with pytest.raises(ContactsUnavailableError):
        client.search("dup")


@responses.activate
def test_group_members_pages_up_to_the_cap(client):
    """Members come page after page, no more than asked for."""
    member = {**JEAN, "emails": {}}
    responses.get(
        f"{API}/groups/{SERVICES['uid'][9:]}/members/",
        json={
            "count": 300,
            "next": "http://contacts.test/next",
            "previous": None,
            "group": SERVICES,
            "results": [member] * 200,
        },
    )
    responses.get(
        f"{API}/groups/{SERVICES['uid'][9:]}/members/",
        json={
            "count": 300,
            "next": None,
            "previous": "http://contacts.test/previous",
            "group": SERVICES,
            "results": [member] * 100,
        },
    )

    result = client.group_members(SERVICES["uid"][9:], max_members=250)

    assert result.group.name == "Services techniques"
    assert result.count == 300
    assert len(result.members) == 250
    # Members without an address are listed, to be named to the user.
    assert result.members[0].email is None
    assert [call.request.params["page"] for call in responses.calls] == ["1", "2"]


@responses.activate
def test_report_invited(client):
    """The people invited go to Contacts, on behalf of the organizer."""
    responses.post(f"{API}/interactions/", status=204)

    client.report_invited([{"email": "jean@perso.example"}, {"uid": SERVICES["uid"]}])

    request = responses.calls[0].request
    assert json.loads(request.body) == {
        "kind": "event_invite",
        "items": [{"email": "jean@perso.example"}, {"uid": SERVICES["uid"]}],
    }
    assert "on_behalf_of=agent%40brigny.example" in request.url
    assert request.headers["X-Channel-Id"] == "channel-id"
    assert request.headers["X-API-Key"] == "secret"


@responses.activate
def test_report_invited_refused(client):
    """A report Contacts finds wrong is not mistaken for Contacts being down."""
    responses.post(
        f"{API}/interactions/",
        json={"type": "validation_error", "errors": []},
        status=400,
    )

    with pytest.raises(ContactsRequestError):
        client.report_invited([{"email": "jean@perso.example"}])

    assert cache.get(UNAVAILABLE_CACHE_KEY) is None


@pytest.mark.parametrize(
    ("overrides", "enabled"),
    [
        ({}, True),
        # Reports need the channel, whatever the other calls use.
        ({"CONTACTS_AUTH_MODE": "token"}, True),
        ({"CONTACTS_BASE_URL": None}, False),
        ({"CONTACTS_CHANNEL_ID": None}, False),
        ({"CONTACTS_CHANNEL_API_KEY": None}, False),
    ],
)
def test_is_reporting_enabled(overrides, enabled):
    """Reports are sent only through a channel."""
    settings = {
        "CONTACTS_BASE_URL": "http://contacts.test",
        "CONTACTS_AUTH_MODE": "channel",
        "CONTACTS_CHANNEL_ID": "channel-id",
        "CONTACTS_CHANNEL_API_KEY": "secret",
        **overrides,
    }
    with override_settings(**settings):
        assert is_reporting_enabled() is enabled


@pytest.mark.parametrize(
    ("overrides", "enabled"),
    [
        ({"CONTACTS_BASE_URL": None}, False),
        ({"CONTACTS_AUTH_MODE": "token", "OIDC_STORE_ACCESS_TOKEN": False}, False),
        ({"CONTACTS_AUTH_MODE": "token", "OIDC_STORE_ACCESS_TOKEN": True}, True),
        ({"CONTACTS_AUTH_MODE": "channel", "CONTACTS_CHANNEL_API_KEY": None}, False),
        ({"CONTACTS_AUTH_MODE": "channel"}, True),
    ],
)
def test_is_contacts_enabled(overrides, enabled):
    """Contacts is called only once Calendars has what it needs to."""
    settings = {
        "CONTACTS_BASE_URL": "http://contacts.test",
        "CONTACTS_CHANNEL_ID": "channel-id",
        "CONTACTS_CHANNEL_API_KEY": "secret",
        **overrides,
    }
    with override_settings(**settings):
        assert is_contacts_enabled() is enabled
