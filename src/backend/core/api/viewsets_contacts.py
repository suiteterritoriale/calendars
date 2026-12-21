"""Contacts and groups that the attendee field suggests.

The suggestions are the users of the organization of the user. With
Contacts, the address book of the user comes first.
"""

from typing import Any

from django.db.models import Q

from rest_framework import exceptions, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle

from core import models
from core.services.contacts import (
    AddressBookEntry,
    ContactsRequestError,
    ContactsUnavailableError,
    GroupTooLargeError,
    get_contacts_client,
    is_contacts_enabled,
)
from core.services.contacts.client import GROUP, INDIVIDUAL, UID_PREFIX
from core.services.contacts.tasks import queue_invitation_report

from . import permissions
from .viewsets import UserListThrottleBurst, UserListThrottleSustained

SEARCH_LIMIT = 15
# Leaves room for the users of the organization.
CONTACTS_SEARCH_LIMIT = 10
# Contacts refuses longer queries.
MAX_QUERY_LENGTH = 200
# A shorter query lists too many users of the organization.
LOCAL_MIN_QUERY_LENGTH = 3
# The most members a group is expanded into. A larger group is refused.
MAX_GROUP_MEMBERS = 1000


class GroupMembersThrottle(UserRateThrottle):
    """Expanding a group pages through Contacts: rarer than a search."""

    scope = "contacts_group_members"


def _group_members_unavailable() -> Response:
    return Response(
        {"detail": "The members of this group are not available. Try again later."},
        status=status.HTTP_503_SERVICE_UNAVAILABLE,
    )


def _contact(
    kind: str,
    email: str,
    name: str,
    user_id: str | None = None,
    invitation_name: str = "",
) -> dict[str, Any]:
    """A contact as the API answers it: a person or an organization.

    The kind is the JSContact kind: ``individual`` or ``org``. Without an
    account, the address is the id.

    ``full_name`` is for the user only. ``invitation_name`` is the name the
    invitation may give the attendee: the name of their account. A name from
    the address book of the user stays private.
    """
    return {
        "kind": kind,
        "id": user_id or email,
        "email": email,
        "full_name": name,
        "invitation_name": invitation_name,
    }


def _serialize(entry: AddressBookEntry) -> dict[str, Any] | None:
    """An entry of the address book as the API answers it, or None."""
    if entry.kind == GROUP:
        return {
            "kind": GROUP,
            "id": entry.id,
            "name": entry.name,
            "email": entry.email or "",
            "members_count": entry.members_count,
        }
    # A contact without an address cannot be invited.
    if not entry.email:
        return None
    return _contact(entry.kind, entry.email, entry.name)


def _search_organization(user: models.User, query: str) -> list[dict[str, Any]]:
    """The active users of the organization of *user* matching *query*."""
    if not user.organization_id or len(query) < LOCAL_MIN_QUERY_LENGTH:
        return []
    users = (
        models.User.objects.filter(is_active=True, organization_id=user.organization_id)
        .filter(Q(email__icontains=query) | Q(full_name__icontains=query))
        # A user without an address cannot be invited.
        .filter(Q(email__gt="") | Q(admin_email__gt=""))
        .order_by("full_name", "email")[:SEARCH_LIMIT]
    )
    return [
        _contact(
            INDIVIDUAL,
            found.email or found.admin_email,
            found.full_name or "",
            str(found.pk),
            found.full_name or "",
        )
        for found in users
    ]


def _search_contacts(request: Request, query: str) -> list[dict[str, Any]]:
    """The address book entries matching *query*, or none without Contacts."""
    if not is_contacts_enabled():
        return []
    try:
        entries = get_contacts_client(request).search(query, CONTACTS_SEARCH_LIMIT)
    except (ContactsUnavailableError, ContactsRequestError):
        return []
    results = []
    emails = set()
    for result in map(_serialize, entries):
        if not result:
            continue
        # Two cards can have the same address. The first one ranks higher.
        if result["kind"] != GROUP:
            email = result["email"].lower()
            if email in emails:
                continue
            emails.add(email)
        results.append(result)
    return results


class ContactViewSet(viewsets.ViewSet):
    """Contacts and groups to invite to an event.

    - ``GET /contacts/?q=``: contacts and groups, best first. Each result has
      a JSContact ``kind``: ``individual``, ``org`` or ``group``.
    - ``GET /contacts/groups/<id>/members/``: the members of a group, as
      contacts. Calendars invites each member that has an address.
    """

    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [UserListThrottleBurst, UserListThrottleSustained]

    def list(self, request: Request) -> Response:
        """Search the contacts and groups to invite, best first."""
        query = request.query_params.get("q", "").strip()[:MAX_QUERY_LENGTH]
        if not query:
            return Response([])
        results = _search_contacts(request, query)
        # The address book holds the name the user gave: its entry is the
        # one listed for an address the organization knows too. The
        # invitation keeps the name of the account. A group is not a contact,
        # even with the address of a user.
        listed = {
            result["email"].lower(): result
            for result in results
            if result["kind"] != GROUP
        }
        for user in _search_organization(request.user, query):
            entry = listed.get(user["email"].lower())
            if entry:
                entry["invitation_name"] = user["invitation_name"]
            elif len(results) < SEARCH_LIMIT:
                results.append(user)
        return Response(results)

    @action(
        detail=False,
        methods=["get"],
        url_path=r"groups/(?P<group_id>[^/.]+)/members",
        url_name="group-members",
        throttle_classes=[GroupMembersThrottle],
    )
    def group_members(self, request: Request, group_id: str | None = None) -> Response:
        """List the members of a group that have an address.

        The pick of a group is reported to Contacts, so the group ranks
        higher next time.
        """
        if not is_contacts_enabled():
            raise exceptions.NotFound("Group not found.")
        try:
            members = get_contacts_client(request).group_members(
                group_id, MAX_GROUP_MEMBERS
            )
        except GroupTooLargeError as error:
            return Response(
                {
                    "detail": "This group is too large to invite.",
                    "members_count": error.count,
                    "max_members": MAX_GROUP_MEMBERS,
                },
                status=status.HTTP_422_UNPROCESSABLE_ENTITY,
            )
        except ContactsRequestError as error:
            if error.status_code == status.HTTP_404_NOT_FOUND:
                raise exceptions.NotFound("Group not found.") from error
            return _group_members_unavailable()
        except ContactsUnavailableError:
            return _group_members_unavailable()

        queue_invitation_report(
            request.user.email, [{"uid": f"{UID_PREFIX}{group_id}"}]
        )
        return Response(
            [
                _contact(member.kind, member.email, member.name)
                for member in members
                if member.email
            ]
        )
