"""Client of the external API of Contacts.

Two ways to call it, behind the same client: as the user, with the access
token of their session, or as Calendars, through a Contacts channel, on
behalf of the user. Either way, Contacts answers with what this user sees
there.
"""

import logging
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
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
# The card kinds of the entries that hold an address of their own.
CONTACT_KINDS = (INDIVIDUAL, ORG)
UID_PREFIX = "urn:uuid:"
# The most members Contacts serves a page.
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


class ContactsRequestError(Exception):
    """Contacts refused the request itself: a bad query, an unknown group."""

    def __init__(self, status_code: int, detail: Any) -> None:
        super().__init__(f"Contacts refused the request (HTTP {status_code})")
        self.status_code = status_code
        self.detail = detail


def _vendor_property(card: dict[str, Any], name: str) -> Any:
    """A vendor property of *card*, whatever domain prefixes it."""
    suffix = f":{name}"
    for key, value in card.items():
        if key.endswith(suffix):
            return value
    return None


def _card_emails(card: dict[str, Any]) -> list[str]:
    """Every address of *card*, once, the preferred ones (lowest ``pref``) first.

    The others keep the order of the card.
    """
    entries = sorted(
        (
            entry
            for entry in (card.get("emails") or {}).values()
            if isinstance(entry, dict) and entry.get("address")
        ),
        key=lambda entry: entry.get("pref") or float("inf"),
    )
    emails: dict[str, str] = {}
    for entry in entries:
        address = entry["address"].strip()
        emails.setdefault(address.lower(), address)
    return list(emails.values())


@dataclass(frozen=True)
class AddressBookEntry:
    """A card of the address book.

    A person (``individual``), an organization (``org``) or a group.
    """

    id: str
    kind: str
    name: str
    # The preferred address, the one a group is written to through.
    email: str | None
    members_count: int | None = None
    # personal: kept by the user. organization: kept by the organization.
    scope: str = "personal"
    # Every address, the preferred one first.
    emails: tuple[str, ...] = ()

    @classmethod
    def from_card(cls, card: dict[str, Any]) -> "AddressBookEntry | None":
        """The entry of a JSContact card, or None for a card of another kind."""
        kind = card.get("kind")
        if kind not in (*CONTACT_KINDS, GROUP):
            return None
        uid = card["uid"]
        if uid.lower().startswith(UID_PREFIX):
            uid = uid[len(UID_PREFIX) :]
        emails = _card_emails(card)
        return cls(
            id=uid,
            kind=kind,
            name=(card.get("name") or {}).get("full") or "",
            email=emails[0] if emails else None,
            members_count=_vendor_property(card, "membersCount"),
            scope=_vendor_property(card, "scope") or "personal",
            emails=tuple(emails),
        )


@dataclass(frozen=True)
class GroupMembers:
    """A group and its members, up to the number asked for."""

    group: AddressBookEntry | None
    members: list[AddressBookEntry] = field(default_factory=list)
    # All the members the user sees, also those past the number asked for.
    count: int = 0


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
        failure = RefreshOIDCAccessToken(lambda request: None).process_request(
            self.request
        )
        return failure is None and bool(self.request.session.get("oidc_access_token"))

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
        """A channel key does not expire: nothing to renew."""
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
    ) -> tuple[int, Any]:
        """Call Contacts, the token renewed once if refused.

        Returns the status code and the decoded answer.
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
                )
            except requests.RequestException as error:
                self._record_failure(operation, describe_error(error))
                # ``from None``: the context would bring the URL back.
                raise ContactsUnavailableError("Contacts is unreachable") from None
            if response.status_code != 401 or attempt or not self.auth.renew():
                break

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
            try:
                detail = response.json()
            except ValueError:
                detail = {}
            raise ContactsRequestError(response.status_code, detail)
        if response.status_code == 204:
            return response.status_code, None
        try:
            return response.status_code, response.json()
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
        _status, data = self._request(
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

    def group_members(self, group_id: str, max_members: int) -> GroupMembers:
        """The members of a group, up to *max_members*, in alphabetical order.

        Members without an address are listed too.
        """
        members: list[AddressBookEntry] = []
        page = 1
        while True:
            _status, data = self._request(
                "GET",
                f"/groups/{group_id}/members/",
                "group members",
                params={"page": page, "page_size": MEMBERS_PAGE_SIZE},
            )
            with self._reading("group members"):
                members.extend(
                    entry
                    for card in data["results"]
                    if (entry := AddressBookEntry.from_card(card)) is not None
                )
                if not data["next"] or len(members) >= max_members:
                    break
            page += 1
        with self._reading("group members"):
            return GroupMembers(
                group=AddressBookEntry.from_card(data["group"]),
                members=members[:max_members],
                count=data["count"],
            )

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
    """Whether Calendars is set up to call Contacts."""
    if not settings.CONTACTS_BASE_URL:
        return False
    if settings.CONTACTS_AUTH_MODE == "channel":
        return bool(settings.CONTACTS_CHANNEL_ID and settings.CONTACTS_CHANNEL_API_KEY)
    return bool(settings.OIDC_STORE_ACCESS_TOKEN)


def is_reporting_enabled() -> bool:
    """Whether Calendars tells Contacts whom its users invite.

    Reports are sent from a worker, with no session to take a token from:
    they need a Contacts channel holding ``interactions:write``, whatever
    ``CONTACTS_AUTH_MODE`` says for the other calls.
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
    auth: Auth
    if settings.CONTACTS_AUTH_MODE == "channel":
        auth = ChannelAuth(
            settings.CONTACTS_CHANNEL_ID,
            settings.CONTACTS_CHANNEL_API_KEY,
            request.user.email,
        )
    else:
        auth = TokenAuth(request)
    return ContactsClient(settings.CONTACTS_BASE_URL, auth, settings.CONTACTS_TIMEOUT)
