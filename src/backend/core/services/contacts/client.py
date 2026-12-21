"""Client of the external API of Contacts.

Calendars searches the address book as the user, with the access token of
their session, so that Contacts answers with what this user sees there. It
reports the invitations through a Contacts channel, on behalf of the user
who sends them: a worker sends the reports, with no session to take a token
from.
"""

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Protocol

from django.conf import settings
from django.core.cache import cache
from django.http import HttpRequest

import requests
from lasuite.oidc_login.middleware import RefreshOIDCAccessToken

logger = logging.getLogger(__name__)

API_PATH = "/external_api/v1.0"
INDIVIDUAL = "individual"
ORG = "org"
GROUP = "group"
# The card kinds that Calendars invites directly by email.
CONTACT_KINDS = (INDIVIDUAL, ORG)
UID_PREFIX = "urn:uuid:"
# The maximum page size of Contacts for the members of a group, by default.
MEMBERS_PAGE_SIZE = 200
INVITATION_KIND = "event_invite"

# Failures within the window that make Contacts be left alone for
# CONTACTS_UNAVAILABLE_COOLDOWN: one slow search is not an outage.
FAILURES_CACHE_KEY = "contacts:failures"
FAILURES_WINDOW = 30
FAILURES_THRESHOLD = 5
UNAVAILABLE_CACHE_KEY = "contacts:unavailable"
# A report is sent from a worker: nobody waits for it, and Contacts records
# it under a lock of the user.
REPORT_TIMEOUT = 10


class ContactsUnavailableError(Exception):
    """Contacts cannot answer: off, unreachable, failing or refusing Calendars."""


class GroupTooLargeError(Exception):
    """The group has more members than the caller takes."""

    def __init__(self, count: int) -> None:
        super().__init__(f"The group has {count} members")
        self.count = count


class ContactsRequestError(Exception):
    """Contacts refused the request itself: a bad query, an unknown group."""

    def __init__(self, status_code: int) -> None:
        super().__init__(f"Contacts refused the request (HTTP {status_code})")
        self.status_code = status_code


def _vendor_property(card: dict[str, Any], name: str) -> Any:
    """A vendor property of *card*, whatever domain prefixes it."""
    suffix = f":{name}"
    for key, value in card.items():
        if key.endswith(suffix):
            return value
    return None


def _preferred_email(card: dict[str, Any]) -> str | None:
    """The address of *card* with the lowest ``pref``, else its first one."""
    entries = [
        entry
        for entry in (card.get("emails") or {}).values()
        if isinstance(entry, dict) and entry.get("address")
    ]
    if not entries:
        return None
    preferred = min(entries, key=lambda entry: entry.get("pref") or float("inf"))
    return preferred["address"].strip()


@dataclass(frozen=True)
class AddressBookEntry:
    """A card of the address book.

    A person (``individual``), an organization (``org``) or a group.
    """

    id: str
    kind: str
    name: str
    # The preferred address.
    email: str | None
    members_count: int | None = None

    @classmethod
    def from_card(cls, card: dict[str, Any]) -> "AddressBookEntry | None":
        """The entry of a JSContact card, or None for a card of another kind."""
        kind = card.get("kind")
        if kind not in (*CONTACT_KINDS, GROUP):
            return None
        uid = card["uid"]
        if uid.lower().startswith(UID_PREFIX):
            uid = uid[len(UID_PREFIX) :]
        return cls(
            id=uid,
            kind=kind,
            name=(card.get("name") or {}).get("full") or "",
            email=_preferred_email(card),
            members_count=_vendor_property(card, "membersCount"),
        )


def describe_error(error: Exception) -> str:
    """Name a failed call for the logs, without its message.

    The message of a ``requests`` error carries the URL, whose query holds
    what the user typed in the attendee field.
    """
    response = getattr(error, "response", None)
    if response is not None:
        return f"{type(error).__name__} (HTTP {response.status_code})"
    return type(error).__name__


class Auth(Protocol):
    """How the client names the user to Contacts."""

    def prepare(self) -> tuple[dict[str, str], dict[str, str]]:
        """The headers and query parameters naming the user to Contacts."""

    def renew(self) -> bool:
        """Get other credentials, the ones sent having been refused."""


class TokenAuth:
    """Calls Contacts as the user, with the access token of their session."""

    def __init__(self, request: Any) -> None:
        # The Django request: the refresh middleware works on it.
        self.request: HttpRequest = getattr(request, "_request", request)

    def _refresh(self, force: bool = False) -> bool:
        """Refresh the access token when the session deems it expired.

        Returns whether a usable token is held afterwards.
        """
        if force:
            # The session trusts a token for OIDC_RENEW_ID_TOKEN_EXPIRY_SECONDS,
            # which can outlast the token itself.
            self.request.session["oidc_id_token_expiration"] = 0
        session = self.request.session
        id_token = session.get("oidc_id_token")
        try:
            failure = RefreshOIDCAccessToken(lambda request: None).process_request(
                self.request
            )
        except Exception as error:  # noqa: BLE001  # pylint: disable=broad-exception-caught
            # The middleware fails when the identity provider keeps the
            # refresh token (django-lasuite#132). Then no token is usable.
            # Only the name of the error is logged: no token, no user.
            logger.warning(
                "Refreshing the access token for Contacts failed: %s",
                type(error).__name__,
            )
            return False
        finally:
            # A refresh drops the ID token, which logout at the identity
            # provider needs. Without that logout, silent login signs the
            # user back in.
            if id_token and not session.get("oidc_id_token"):
                session["oidc_id_token"] = id_token
        return failure is None and bool(session.get("oidc_access_token"))

    def prepare(self) -> tuple[dict[str, str], dict[str, str]]:
        """The headers and query parameters naming the user to Contacts."""
        if not self._refresh():
            raise ContactsUnavailableError("No usable access token in the session")
        token = self.request.session["oidc_access_token"]
        return {"Authorization": f"Bearer {token}"}, {}

    def renew(self) -> bool:
        """Get another token, the one sent having been refused."""
        return self._refresh(force=True)


class ChannelAuth:
    """Calls Contacts as Calendars, on behalf of a user, through a channel."""

    def __init__(self, channel_id: str, api_key: str, email: str) -> None:
        self.channel_id = channel_id
        self.api_key = api_key
        self.email = email

    def prepare(self) -> tuple[dict[str, str], dict[str, str]]:
        """The headers and query parameters naming the user to Contacts."""
        return (
            {"X-Channel-Id": self.channel_id, "X-API-Key": self.api_key},
            # Contacts looks the user up by email, then by sub.
            {"on_behalf_of": self.email},
        )

    def renew(self) -> bool:
        """Calendars cannot refresh the credentials of a channel."""
        return False


class ContactsClient:
    """The calls Calendars makes to Contacts, for one user."""

    def __init__(self, base_url: str, auth: Auth, timeout: float) -> None:
        self.api_url = f"{base_url.rstrip('/')}{API_PATH}"
        self.auth = auth
        self.timeout = timeout

    @staticmethod
    def _record_failure(operation: str, reason: str) -> None:
        """Log a failure, and leave Contacts alone once they pile up."""
        logger.warning("Contacts %s failed: %s", operation, reason)
        try:
            failures = cache.incr(FAILURES_CACHE_KEY)
        except ValueError:
            cache.set(FAILURES_CACHE_KEY, 1, timeout=FAILURES_WINDOW)
            failures = 1
        if failures >= FAILURES_THRESHOLD:
            cache.set(
                UNAVAILABLE_CACHE_KEY,
                True,
                timeout=settings.CONTACTS_UNAVAILABLE_COOLDOWN,
            )

    def _request(  # pylint: disable=too-many-arguments
        self,
        method: str,
        path: str,
        operation: str,
        *,
        params: dict[str, Any] | None = None,
        json: dict[str, Any] | None = None,
    ) -> Any:
        """Call Contacts. After an HTTP 401, refresh the token and try again once.

        Only the token of a user can be refreshed. Returns the decoded answer.
        """
        if cache.get(UNAVAILABLE_CACHE_KEY):
            raise ContactsUnavailableError("Contacts failed recently")
        for attempt in range(2):
            headers, auth_params = self.auth.prepare()
            try:
                response = requests.request(
                    method,
                    f"{self.api_url}{path}",
                    params={**(params or {}), **auth_params},
                    json=json,
                    headers=headers,
                    timeout=self.timeout,
                    # Requests can forward custom channel headers on redirects.
                    allow_redirects=False,
                )
            except requests.RequestException as error:
                self._record_failure(operation, describe_error(error))
                # ``from None``: the context would bring the URL back.
                raise ContactsUnavailableError("Contacts is unreachable") from None
            if response.status_code != 401 or attempt or not self.auth.renew():
                break

        if 300 <= response.status_code < 400:
            raise ContactsUnavailableError("Unexpected redirect from Contacts")
        if response.status_code >= 500:
            self._record_failure(operation, f"HTTP {response.status_code}")
            raise ContactsUnavailableError("Contacts is failing")
        if response.status_code in (401, 403, 429):
            # This user's token or the channel is refused, or the user calls
            # too often: Contacts is not down for everyone.
            logger.warning(
                "Contacts %s refused: HTTP %s", operation, response.status_code
            )
            raise ContactsUnavailableError("Contacts refuses Calendars")
        if response.status_code >= 400:
            raise ContactsRequestError(response.status_code)
        if response.status_code == 204:
            return None
        try:
            return response.json()
        except ValueError:
            self._record_failure(operation, "malformed answer")
            raise ContactsUnavailableError("Contacts answered gibberish") from None

    @contextmanager
    def _reading(self, operation: str) -> Iterator[None]:
        """Turn an answer of an unexpected shape into an unavailable Contacts."""
        try:
            yield
        except (KeyError, TypeError, AttributeError):
            self._record_failure(operation, "unexpected answer")
            raise ContactsUnavailableError("Contacts answered gibberish") from None

    def search(self, query: str, limit: int = 10) -> list[AddressBookEntry]:
        """The people, organizations and groups matching *query*, best first."""
        data = self._request(
            "GET",
            "/search/",
            "search",
            params={
                "q": query,
                "kind": ",".join((*CONTACT_KINDS, GROUP)),
                "limit": limit,
            },
        )
        with self._reading("search"):
            return [
                entry
                for card in data["results"]
                if (entry := AddressBookEntry.from_card(card)) is not None
            ]

    def group_members(self, group_id: str, max_members: int) -> list[AddressBookEntry]:
        """All the members of a group, in alphabetical order.

        Members without an address are listed too. Raises GroupTooLargeError
        when the group has more than *max_members*: a part of a group is not
        the group.
        """
        members: list[AddressBookEntry] = []
        page = 1
        while True:
            data = self._request(
                "GET",
                f"/groups/{group_id}/members/",
                "group members",
                params={"page": page, "page_size": MEMBERS_PAGE_SIZE},
            )
            with self._reading("group members"):
                if data["count"] > max_members:
                    raise GroupTooLargeError(data["count"])
                members.extend(
                    entry
                    for card in data["results"]
                    if (entry := AddressBookEntry.from_card(card)) is not None
                )
                if not data["next"]:
                    break
            page += 1
        return members

    def report_invited(self, items: list[dict[str, str]]) -> None:
        """Tell Contacts that the user invited *items* to an event.

        An item is ``{"email": …}`` for an address, or ``{"uid": …}`` for a
        card of the search. Contacts ranks them higher among the suggestions
        of the user.
        """
        self._request(
            "POST",
            "/interactions/",
            "report invitation",
            json={"kind": INVITATION_KIND, "items": items},
        )


def is_contacts_enabled() -> bool:
    """Whether the search and the members of a group are configured."""
    return bool(settings.CONTACTS_BASE_URL and settings.OIDC_STORE_ACCESS_TOKEN)


def is_reporting_enabled() -> bool:
    """Whether Calendars tells Contacts whom its users invite.

    Reports are sent from a worker, with no session to take a token from:
    they need a Contacts channel holding ``interactions:write``.
    """
    return bool(
        settings.CONTACTS_BASE_URL
        and settings.CONTACTS_CHANNEL_ID
        and settings.CONTACTS_CHANNEL_API_KEY
    )


def get_reporting_client(email: str) -> ContactsClient:
    """The client reporting to Contacts what the user of *email* did."""
    if not is_reporting_enabled():
        raise ContactsUnavailableError("Reports to Contacts are not configured")
    return ContactsClient(
        settings.CONTACTS_BASE_URL,
        ChannelAuth(
            settings.CONTACTS_CHANNEL_ID, settings.CONTACTS_CHANNEL_API_KEY, email
        ),
        REPORT_TIMEOUT,
    )


def get_contacts_client(request: Any) -> ContactsClient:
    """The client calling Contacts for the user of *request*."""
    if not is_contacts_enabled():
        raise ContactsUnavailableError("Contacts is not configured")
    return ContactsClient(
        settings.CONTACTS_BASE_URL, TokenAuth(request), settings.CONTACTS_TIMEOUT
    )
