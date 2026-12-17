"""People and groups that the attendee field suggests.

With Contacts, the suggestions are the address book of the user. Without
Contacts, or when it is unavailable, they are the users of the organization
of the user.
"""

from typing import Any

from django.db.models import Q

from rest_framework import exceptions, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response

from core import models
from core.services.contacts import (
    AddressBookEntry,
    ContactsRequestError,
    ContactsUnavailableError,
    get_contacts_client,
    is_contacts_enabled,
)
from core.services.contacts.client import GROUP, UID_PREFIX
from core.services.contacts.tasks import queue_invitation_report

from . import permissions
from .viewsets import UserListThrottleBurst, UserListThrottleSustained

SEARCH_LIMIT = 10
# Contacts refuses longer queries.
MAX_QUERY_LENGTH = 200
# A shorter query lists too many users of the organization.
LOCAL_MIN_QUERY_LENGTH = 3
# The most members a group is expanded into.
MAX_GROUP_MEMBERS = 1000


def _group_members_unavailable() -> Response:
    return Response(
        {"detail": "The members of this group are not available. Try again later."},
        status=status.HTTP_503_SERVICE_UNAVAILABLE,
    )


def _person(email: str, name: str, user_id: str | None = None) -> dict[str, Any]:
    """A person as the API answers it. Without an account, the address is the id."""
    return {"kind": "user", "id": user_id or email, "email": email, "full_name": name}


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
    # A person without an address cannot be invited.
    if not entry.email:
        return None
    return _person(entry.email, entry.name)


def _search_organization(user: models.User, query: str) -> list[dict[str, Any]]:
    """The active users of the organization of *user* matching *query*."""
    if not user.organization_id or len(query) < LOCAL_MIN_QUERY_LENGTH:
        return []
    users = (
        models.User.objects.filter(is_active=True, organization_id=user.organization_id)
        .filter(Q(email__icontains=query) | Q(full_name__icontains=query))
        .order_by("full_name", "email")[:SEARCH_LIMIT]
    )
    return [
        _person(found.email, found.full_name or "", str(found.pk)) for found in users
    ]


class ContactViewSet(viewsets.ViewSet):
    """People and groups to invite to an event.

    - ``GET /contacts/?q=``: people and groups, best first. Each result has a
      ``kind``: ``user`` or ``group``.
    - ``GET /contacts/groups/<id>/members/``: the members of a group, as
      people. Calendars invites each member that has an address.
    """

    permission_classes = [permissions.IsAuthenticated]
    throttle_classes = [UserListThrottleBurst, UserListThrottleSustained]

    def list(self, request: Request) -> Response:
        """Search the people and groups to invite, best first."""
        query = request.query_params.get("q", "").strip()[:MAX_QUERY_LENGTH]
        if not query:
            return Response([])
        if is_contacts_enabled():
            try:
                entries = get_contacts_client(request).search(query, SEARCH_LIMIT)
            except (ContactsUnavailableError, ContactsRequestError):
                pass
            else:
                results = (_serialize(entry) for entry in entries)
                return Response([result for result in results if result])
        return Response(_search_organization(request.user, query))

    @action(
        detail=False,
        methods=["get"],
        url_path=r"groups/(?P<group_id>[^/.]+)/members",
        url_name="group-members",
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
                _person(member.email, member.name)
                for member in members.members
                if member.email
            ]
        )
