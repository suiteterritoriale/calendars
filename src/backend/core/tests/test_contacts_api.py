"""Tests for the suggestions of the attendee field and the invitation reports.

The field suggests the users of the organization, after the address book of
the user in Contacts. Calendars reports the sent invitations to
Contacts.
"""

# pylint: disable=missing-function-docstring

import json
import logging
import time
from collections.abc import Iterator
from unittest.mock import patch

from django.core.cache import cache

import pytest
import requests
import responses
from cryptography.fernet import Fernet
from lasuite.oidc_login.backends import store_oidc_refresh_token
from pytest_django.fixtures import SettingsWrapper
from rest_framework.test import APIClient

from core import factories, models
from core.api import viewsets_contacts
from core.services.calendar_invitation_service import CalendarInvitationService
from core.services.contacts.tasks import report_invitation_task

pytestmark = pytest.mark.django_db

URL = "/api/v1.0/contacts/"
API = "http://contacts.test/external_api/v1.0"
GROUP_ID = "02e2a7a4-7d0c-4c59-9a37-0f5a53f0a5c1"
ACCESS_TOKEN = "user-access-token"

ICS_REQUEST = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//EN
METHOD:REQUEST
BEGIN:VEVENT
UID:contact-search-1
DTSTART:20260310T100000Z
DTEND:20260310T110000Z
SUMMARY:Team meeting
ORGANIZER:mailto:{organizer}
ATTENDEE;RSVP=TRUE:mailto:bob@example.com
SEQUENCE:{sequence}
END:VEVENT
END:VCALENDAR"""


@pytest.fixture(name="contacts")
def contacts_fixture(settings: SettingsWrapper) -> Iterator[responses.RequestsMock]:
    """Turn on Contacts, with a channel for the reports."""
    settings.CONTACTS_BASE_URL = "http://contacts.test"
    settings.CONTACTS_CHANNEL_ID = "channel-id"
    settings.CONTACTS_CHANNEL_API_KEY = "channel-key"
    settings.OIDC_STORE_ACCESS_TOKEN = True
    with responses.RequestsMock(assert_all_requests_are_fired=False) as mock:
        yield mock


def card(name: str, email: str | None = None, **extra: object) -> dict[str, object]:
    """Return a JSContact card as the search of Contacts returns it."""
    return {
        "@type": "Card",
        "version": "1.0",
        "uid": f"urn:uuid:{name}",
        "kind": "individual",
        "name": {"full": name},
        **({"emails": {"e1": {"address": email, "pref": 1}}} if email else {}),
        **extra,
    }


def group_card() -> dict[str, object]:
    return card(
        "Conseil municipal",
        uid=f"urn:uuid:{GROUP_ID}",
        kind="group",
        **{"numerique.gouv.fr:membersCount": 8},
    )


def logged_in_client(user: models.User) -> APIClient:
    """Return a client with an OIDC access token in its session."""
    client = APIClient()
    client.force_login(
        user, backend="core.authentication.backends.OIDCAuthenticationBackend"
    )
    session = client.session
    session["oidc_access_token"] = ACCESS_TOKEN
    session["oidc_id_token_expiration"] = time.time() + 3600
    session.save()
    return client


def searcher() -> models.User:
    """Return a user that a search for "john" does not match."""
    return factories.UserFactory(
        email="camille.martin@example.com", full_name="Camille Martin"
    )


def send_invitation(
    sequence: int = 0,
    sender: str = "alice@example.com",
    user_email: str = "alice@example.com",
    **kwargs: bool,
) -> bool:
    return CalendarInvitationService().send_invitation(
        sender_email=f"mailto:{sender}",
        recipient_email="mailto:bob@example.com",
        method="REQUEST",
        icalendar_data=ICS_REQUEST.format(sequence=sequence, organizer=sender),
        user_email=user_email,
        **kwargs,
    )


def reports(mock: responses.RequestsMock) -> list[requests.PreparedRequest]:
    """The requests sent to the interactions endpoint of Contacts."""
    return [
        call.request
        for call in mock.calls
        if call.request.url.startswith(f"{API}/interactions/")
    ]


def test_search_refuses_anonymous_users() -> None:
    assert APIClient().get(URL, {"q": "john"}).status_code == 401


def test_search_suggests_the_users_of_the_organization_without_contacts() -> None:
    user = searcher()
    factories.UserFactory(
        email="john.doe@example.com",
        full_name="John Doe",
        organization=user.organization,
    )
    factories.UserFactory(email="john.other@example.com")

    response = logged_in_client(user).get(URL, {"q": "john"})

    assert response.status_code == 200
    assert response.json() == [
        {
            "kind": "individual",
            "email": "john.doe@example.com",
            "full_name": "John Doe",
            "invitation_name": "John Doe",
        }
    ]


def test_search_suggests_a_user_by_any_address() -> None:
    user = searcher()
    factories.UserFactory(
        email=None,
        admin_email="john.admin@example.com",
        full_name="John Admin",
        organization=user.organization,
    )
    # A user without an address cannot be invited.
    factories.UserFactory(
        email=None, full_name="John Nobody", organization=user.organization
    )

    response = logged_in_client(user).get(URL, {"q": "john"})

    assert response.status_code == 200
    assert [result["email"] for result in response.json()] == ["john.admin@example.com"]


def test_search_matches_admin_email_only_as_a_fallback() -> None:
    user = searcher()
    for email, admin_email in (
        (None, "support1@example.com"),
        ("", "support2@example.com"),
        ("public@example.com", "support3@example.com"),
    ):
        factories.UserFactory(
            email=email,
            admin_email=admin_email,
            full_name="Reception",
            organization=user.organization,
        )

    response = logged_in_client(user).get(URL, {"q": "SUPPORT"})

    assert sorted(result["email"] for result in response.json()) == [
        "support1@example.com",
        "support2@example.com",
    ]


def test_search_keeps_the_first_account_per_address() -> None:
    user = searcher()
    for name, email in (("Alice", "office@example.com"), ("Bob", "Office@example.com")):
        factories.UserFactory(
            email=email, full_name=name, organization=user.organization
        )

    response = logged_in_client(user).get(URL, {"q": "office"})

    assert [(r["full_name"], r["invitation_name"]) for r in response.json()] == [
        ("Alice", "Alice")
    ]


def test_search_of_the_organization_needs_three_characters() -> None:
    user = searcher()
    factories.UserFactory(email="john.doe@example.com", organization=user.organization)

    assert logged_in_client(user).get(URL, {"q": "jo"}).json() == []


def test_search_suggests_the_contacts_and_groups_of_the_user(
    contacts: responses.RequestsMock,
) -> None:
    user = factories.UserFactory()
    contacts.get(
        f"{API}/search/",
        json={
            "results": [
                card("Félix Marchand", "felix@example.com"),
                # A person without an address cannot be invited.
                card("Louis Garnier"),
                card("Mairie de Brigny", "mairie@example.com", kind="org"),
                group_card(),
            ]
        },
    )

    response = logged_in_client(user).get(URL, {"q": "f"})

    assert response.status_code == 200
    assert response.json() == [
        {
            "kind": "individual",
            "email": "felix@example.com",
            "full_name": "Félix Marchand",
            # The name the user gave stays out of the invitation.
            "invitation_name": "",
        },
        {
            "kind": "org",
            "email": "mairie@example.com",
            "full_name": "Mairie de Brigny",
            "invitation_name": "",
        },
        {
            "kind": "group",
            "id": GROUP_ID,
            "name": "Conseil municipal",
            "email": "",
            "members_count": 8,
        },
    ]
    sent = contacts.calls[0].request
    assert sent.headers["Authorization"] == f"Bearer {ACCESS_TOKEN}"
    assert sent.params["q"] == "f"


def test_search_lists_the_organization_after_the_address_book(
    contacts: responses.RequestsMock,
) -> None:
    user = searcher()
    john = factories.UserFactory(
        email="john.doe@example.com", organization=user.organization
    )
    factories.UserFactory(
        email="Johanna.Petit@example.com",
        full_name="Johanna Petit",
        organization=user.organization,
    )
    contacts.get(
        f"{API}/search/",
        json={"results": [card("Jo Petit", "johanna.petit@example.com")]},
    )

    response = logged_in_client(user).get(URL, {"q": "joh"})

    assert [result["email"] for result in response.json()] == [
        "johanna.petit@example.com",
        john.email,
    ]
    # The field shows the name the user gave, the invitation the name of the
    # account.
    assert response.json()[0]["full_name"] == "Jo Petit"
    assert response.json()[0]["invitation_name"] == "Johanna Petit"
    assert contacts.calls[0].request.params["limit"] == "10"


def test_search_keeps_a_user_with_the_address_of_a_group(
    contacts: responses.RequestsMock,
) -> None:
    user = searcher()
    john = factories.UserFactory(
        email="john.doe@example.com", organization=user.organization
    )
    contacts.get(
        f"{API}/search/",
        json={
            "results": [
                card(
                    "John's team",
                    "John.Doe@example.com",
                    uid=f"urn:uuid:{GROUP_ID}",
                    kind="group",
                )
            ]
        },
    )

    response = logged_in_client(user).get(URL, {"q": "john"})

    assert [(result["kind"], result["email"]) for result in response.json()] == [
        ("group", "John.Doe@example.com"),
        ("individual", john.email),
    ]
    assert "invitation_name" not in response.json()[0]


def test_search_lists_an_address_of_the_address_book_once(
    contacts: responses.RequestsMock,
) -> None:
    user = factories.UserFactory()
    contacts.get(
        f"{API}/search/",
        json={
            "results": [
                card("Félix Marchand", "felix@example.com"),
                card("Félix M.", "Felix@example.com", uid="urn:uuid:other"),
                card(
                    "Félix's team",
                    "felix@example.com",
                    uid=f"urn:uuid:{GROUP_ID}",
                    kind="group",
                ),
            ]
        },
    )

    response = logged_in_client(user).get(URL, {"q": "f"})

    assert [
        (result["kind"], result["email"], result.get("full_name"))
        for result in response.json()
    ] == [
        ("individual", "felix@example.com", "Félix Marchand"),
        ("group", "felix@example.com", None),
    ]


def expired_session_client(settings: SettingsWrapper, user: models.User) -> APIClient:
    """Return a client whose access token the real middleware refreshes."""
    settings.OIDC_OP_TOKEN_ENDPOINT = "https://oidc.test/token"
    settings.OIDC_OP_LOGOUT_ENDPOINT = "https://oidc.test/logout"
    settings.OIDC_STORE_ID_TOKEN = True
    settings.OIDC_STORE_REFRESH_TOKEN = True
    settings.OIDC_STORE_REFRESH_TOKEN_KEY = Fernet.generate_key().decode()
    client = logged_in_client(user)
    session = client.session
    session["oidc_id_token"] = "the-id-token"
    session["oidc_id_token_expiration"] = 0
    store_oidc_refresh_token(session, "the-refresh-token")
    session.save()
    return client


def assert_logout_at_the_identity_provider(client: APIClient) -> None:
    response = client.get("/api/v1.0/logout/")

    assert response.status_code == 302
    assert response["Location"].startswith("https://oidc.test/logout?")
    assert "id_token_hint=the-id-token" in response["Location"]


def test_token_refresh_keeps_the_logout_at_the_identity_provider(
    contacts: responses.RequestsMock, settings: SettingsWrapper
) -> None:
    """The real refresh middleware drops the ID token. Logout needs it."""
    client = expired_session_client(settings, factories.UserFactory())
    contacts.post(
        "https://oidc.test/token",
        json={
            "access_token": "new-access-token",
            "id_token": "unchecked-id-token",
            "refresh_token": "new-refresh-token",
            "expires_in": 300,
        },
    )
    contacts.get(f"{API}/search/", json={"results": []})

    assert client.get(URL, {"q": "f"}).status_code == 200
    search = [call.request for call in contacts.calls if "/search/" in call.request.url]
    assert search[0].headers["Authorization"] == "Bearer new-access-token"

    assert_logout_at_the_identity_provider(client)


def test_failed_token_refresh_falls_back_on_the_organization(
    contacts: responses.RequestsMock,
    settings: SettingsWrapper,
    core_caplog: pytest.LogCaptureFixture,
) -> None:
    """The middleware fails without a new refresh token (django-lasuite#132)."""
    user = searcher()
    john = factories.UserFactory(
        email="john.doe@example.com", organization=user.organization
    )
    client = expired_session_client(settings, user)
    # RFC 6749 lets the identity provider keep the refresh token.
    contacts.post(
        "https://oidc.test/token",
        json={"access_token": "new-access-token", "expires_in": 300},
    )

    with core_caplog.at_level(logging.WARNING):
        search = client.get(URL, {"q": "john"})
        members = client.get(f"{URL}groups/{GROUP_ID}/members/")

    assert search.status_code == 200
    assert [result["email"] for result in search.json()] == [john.email]
    assert members.status_code == 503
    assert not [call for call in contacts.calls if call.request.url.startswith(API)]
    assert "AttributeError" in core_caplog.text
    for secret in ("new-access-token", "the-refresh-token", "the-id-token", "john"):
        assert secret not in core_caplog.text
    assert user.email not in core_caplog.text

    assert_logout_at_the_identity_provider(client)


def test_search_falls_back_on_the_organization_when_contacts_is_down(
    contacts: responses.RequestsMock,
) -> None:
    user = searcher()
    john = factories.UserFactory(
        email="john.doe@example.com", organization=user.organization
    )
    contacts.get(f"{API}/search/", body=requests.ConnectionError())

    response = logged_in_client(user).get(URL, {"q": "john"})

    assert [result["email"] for result in response.json()] == [john.email]


def test_group_members_are_listed_and_the_group_pick_is_reported(
    contacts: responses.RequestsMock,
) -> None:
    user = factories.UserFactory(email="camille@example.com")
    contacts.get(
        f"{API}/groups/{GROUP_ID}/members/",
        json={
            "count": 2,
            "next": None,
            "group": group_card(),
            "results": [
                card("Amandine Aminoff", "amandine@example.com"),
                card("Louis Garnier"),
            ],
        },
    )
    contacts.post(f"{API}/interactions/", status=204)

    response = logged_in_client(user).get(f"{URL}groups/{GROUP_ID}/members/")

    assert response.status_code == 200
    # A member without an address cannot be invited.
    assert response.json() == [
        {
            "kind": "individual",
            "email": "amandine@example.com",
            "full_name": "Amandine Aminoff",
            "invitation_name": "",
        }
    ]
    [report] = reports(contacts)
    assert json.loads(report.body) == {
        "kind": "event_invite",
        "items": [{"uid": f"urn:uuid:{GROUP_ID}"}],
    }
    assert report.params["on_behalf_of"] == "camille@example.com"


def test_group_members_refuse_a_group_too_large(
    contacts: responses.RequestsMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(viewsets_contacts, "MAX_GROUP_MEMBERS", 2)
    user = factories.UserFactory()
    contacts.get(
        f"{API}/groups/{GROUP_ID}/members/",
        json={
            "count": 3,
            "next": "http://contacts.test/next",
            "group": group_card(),
            "results": [card("Amandine Aminoff", "amandine@example.com")] * 2,
        },
    )
    contacts.post(f"{API}/interactions/", status=204)

    response = logged_in_client(user).get(f"{URL}groups/{GROUP_ID}/members/")

    assert response.status_code == 422
    assert response.json()["members_count"] == 3
    assert response.json()["max_members"] == 2
    # Only the first page is read, and the pick is not reported.
    assert len(contacts.calls) == 1


def test_group_members_have_their_own_throttle(
    contacts: responses.RequestsMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache.clear()
    monkeypatch.setattr(
        viewsets_contacts.GroupMembersThrottle,
        "THROTTLE_RATES",
        {"contacts_group_members": "1/hour"},
    )
    user = factories.UserFactory()
    contacts.get(f"{API}/groups/{GROUP_ID}/members/", status=404, json={})
    client = logged_in_client(user)

    assert client.get(f"{URL}groups/{GROUP_ID}/members/").status_code == 404
    assert client.get(f"{URL}groups/{GROUP_ID}/members/").status_code == 429
    # The search keeps its own quota.
    assert client.get(URL, {"q": "jo"}).status_code == 200


def test_group_members_answer_404_for_an_unknown_group(
    contacts: responses.RequestsMock,
) -> None:
    user = factories.UserFactory()
    contacts.get(f"{API}/groups/{GROUP_ID}/members/", status=404, json={})

    response = logged_in_client(user).get(f"{URL}groups/{GROUP_ID}/members/")

    assert response.status_code == 404


def test_group_members_answer_503_when_contacts_is_down(
    contacts: responses.RequestsMock,
) -> None:
    user = factories.UserFactory()
    contacts.get(f"{API}/groups/{GROUP_ID}/members/", body=requests.ConnectionError())

    response = logged_in_client(user).get(f"{URL}groups/{GROUP_ID}/members/")

    assert response.status_code == 503


def test_group_members_answer_404_without_contacts() -> None:
    user = factories.UserFactory()

    response = logged_in_client(user).get(f"{URL}groups/{GROUP_ID}/members/")

    assert response.status_code == 404


def test_first_invitation_is_reported_for_the_user(
    contacts: responses.RequestsMock,
) -> None:
    contacts.post(f"{API}/interactions/", status=204)

    assert send_invitation() is True

    [report] = reports(contacts)
    assert json.loads(report.body) == {
        "kind": "event_invite",
        "items": [{"email": "bob@example.com"}],
    }
    assert report.params["on_behalf_of"] == "alice@example.com"
    assert report.headers["X-Channel-Id"] == "channel-id"
    assert report.headers["X-API-Key"] == "channel-key"
    assert "Authorization" not in report.headers


def test_new_attendee_of_a_known_event_is_reported(
    contacts: responses.RequestsMock,
) -> None:
    contacts.post(f"{API}/interactions/", status=204)

    assert send_invitation(sequence=2, is_new_attendee=True) is True

    assert len(reports(contacts)) == 1


def test_invitation_from_a_mailbox_is_reported_for_the_user(
    contacts: responses.RequestsMock, settings: SettingsWrapper
) -> None:
    settings.FEATURE_MESSAGES_INTEGRATION = True
    contacts.post(f"{API}/interactions/", status=204)

    with patch.object(
        CalendarInvitationService, "_send_via_messages", return_value=True
    ):
        assert send_invitation(sender="team@example.com", is_mailbox=True) is True

    [report] = reports(contacts)
    assert report.params["on_behalf_of"] == "alice@example.com"


def test_invitation_from_a_shared_calendar_is_reported_for_the_sharee(
    contacts: responses.RequestsMock,
) -> None:
    contacts.post(f"{API}/interactions/", status=204)

    assert send_invitation(sender="dana@example.com", user_email="carol@example.com")

    [report] = reports(contacts)
    assert report.params["on_behalf_of"] == "carol@example.com"


def test_invitation_without_a_user_is_not_reported(
    contacts: responses.RequestsMock,
) -> None:
    assert send_invitation(user_email="") is True

    assert reports(contacts) == []


def test_update_is_not_reported(contacts: responses.RequestsMock) -> None:
    assert send_invitation(sequence=2) is True

    assert reports(contacts) == []


def test_invitation_is_not_reported_without_a_channel(
    contacts: responses.RequestsMock, settings: SettingsWrapper
) -> None:
    settings.CONTACTS_CHANNEL_API_KEY = None

    assert send_invitation() is True

    assert reports(contacts) == []


def test_invitation_is_sent_when_contacts_refuses_the_report(
    contacts: responses.RequestsMock,
) -> None:
    # Contacts answers 403 when it has no user with this address.
    contacts.post(f"{API}/interactions/", status=403, json={"detail": "Unknown user."})

    assert send_invitation() is True

    assert len(reports(contacts)) == 1


def test_invitation_is_sent_when_contacts_is_down(
    contacts: responses.RequestsMock,
) -> None:
    contacts.post(f"{API}/interactions/", body=requests.ConnectionError())

    assert send_invitation() is True


def test_invitation_is_sent_without_contacts() -> None:
    assert send_invitation() is True


def test_invitation_is_sent_when_the_report_cannot_be_queued(
    contacts: responses.RequestsMock,
) -> None:
    with patch.object(
        report_invitation_task, "send", side_effect=ConnectionError
    ) as send:
        assert send_invitation() is True

    send.assert_called_once_with("alice@example.com", [{"email": "bob@example.com"}])
    assert reports(contacts) == []


def test_report_has_its_own_queue() -> None:
    assert report_invitation_task.queue_name == "contacts"
