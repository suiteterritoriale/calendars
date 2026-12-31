"""End-to-end tests: only the organizer of a meeting can change it."""

import icalendar
import pytest

from core import factories
from core.models import User
from core.services.caldav_service import CalDAVHTTPClient
from core.services.resource_service import ResourceService
from core.tests.test_caldav_scheduling_identity import (  # pylint: disable=unused-import
    _add_mailbox_calendar,
    _methods,
    _move,
    fixture_callbacks,
)
from core.tests.test_cross_org_e2e import _create_user_with_calendar

pytestmark = [
    pytest.mark.django_db,
    pytest.mark.xdist_group("caldav"),
]


def _booking(uid: str, organizer: str, room: str, *lines: str, hour: int = 10) -> str:
    """Return a meeting that invites the room."""
    return "\r\n".join(
        (
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Test//Room//EN",
            "BEGIN:VEVENT",
            f"UID:{uid}",
            "DTSTAMP:20990101T000000Z",
            f"DTSTART:20990101T{hour}0000Z",
            f"DTEND:20990101T{hour}3000Z",
            f"SUMMARY:{uid}",
            f"ORGANIZER:mailto:{organizer}",
            f"ATTENDEE:{room}",
            *lines,
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        )
    )


def _read_room(user: User, room_id: str) -> str:
    """Return the data of all the events in the calendar of the room."""
    client = CalDAVHTTPClient().get_dav_client(user)
    url = f"{client.url}calendars/resources/{room_id}/default/"
    return "".join(event.data for event in client.calendar(url=url).events())


@pytest.mark.parametrize("victim", ["guest", "organizer"])
@pytest.mark.parametrize("same_org", [False, True])
def test_event_with_the_same_uid_does_not_change_a_meeting(
    victim: str, same_org: bool, callbacks: dict
) -> None:
    """Another user cannot replace or cancel the event of a guest or of the
    organizer, and the server sends no email. The guest still gets the changes
    of the organizer.
    """
    org = factories.OrganizationFactory(external_id="same-uid")
    other_org = (
        org if same_org else factories.OrganizationFactory(external_id="same-uid-other")
    )
    users = {
        name: _create_user_with_calendar(other_org if name == "other" else org, name)[0]
        for name in ("organizer", "guest", "other")
    }
    calendars = {
        name: CalDAVHTTPClient().get_dav_client(user).principal().calendars()[0]
        for name, user in users.items()
    }

    def read(name: str) -> str:
        return "".join(event.data for event in calendars[name].events())

    organizer = users["organizer"].email
    guest = f"mailto:{users['guest'].email}"
    meeting = calendars["organizer"].save_event(_booking("meeting", organizer, guest))
    before = read(victim)
    assert "UID:meeting" in before

    address = f"mailto:{users[victim].email}"
    event = calendars["other"].save_event(
        _booking("meeting", users["other"].email, address, hour=12)
    )
    assert read(victim) == before
    event.delete()
    assert read(victim) == before

    meeting.delete()
    assert "STATUS:CANCELLED" in read("guest")
    assert _methods(callbacks) == [
        (method, f"mailto:{organizer}", guest) for method in ("REQUEST", "CANCEL")
    ]


@pytest.mark.parametrize("address", ["{email}?x", "principals/resources/{id}"])
@pytest.mark.parametrize("same_org", [False, True])
def test_room_checks_a_booking_with_another_form_of_its_address(
    address: str, same_org: bool
) -> None:
    """SabreDAV finds the room from other addresses than its plain email."""
    org = factories.OrganizationFactory(external_id="room-address")
    user, _, _ = _create_user_with_calendar(org, "room-address")
    room = ResourceService().create_resource(user, "Room", "ROOM")
    calendar = CalDAVHTTPClient().get_dav_client(user).principal().calendars()[0]
    calendar.save_event(_booking("first", user.email, f"mailto:{room['email']}"))

    other_org = (
        org if same_org else factories.OrganizationFactory(external_id="room-other")
    )
    other, _, _ = _create_user_with_calendar(other_org, "room-address-other")
    calendar = CalDAVHTTPClient().get_dav_client(other).principal().calendars()[0]
    form = address.format(email=f"mailto:{room['email']}", id=room["id"])
    before = _read_room(user, room["id"])
    assert "UID:first" in before
    calendar.save_event(_booking("second", other.email, form))
    calendar.save_event(_booking("first", other.email, form, hour=12)).delete()
    assert _read_room(user, room["id"]) == before

    calendar.save_event(_booking("third", other.email, form, hour=14))
    data = _read_room(user, room["id"])
    assert ("UID:third" in data) == same_org
    assert data.count("PARTSTAT=ACCEPTED") == 1 + same_org


@pytest.mark.parametrize("busy", [False, True])
def test_room_follows_a_meeting_to_its_new_organizer(busy: bool) -> None:
    """A move to a calendar with another identity changes the organizer. The
    room keeps the booking, and the new organizer can cancel it.
    """
    org = factories.OrganizationFactory(external_id="room-transfer")
    user, _, _ = _create_user_with_calendar(org, "room-transfer")
    room = ResourceService().create_resource(user, "Room", "ROOM")
    client = CalDAVHTTPClient().get_dav_client(user)
    personal = client.principal().calendars()[0]
    mailbox = "room-mailbox@plugin-test.com"
    mailbox_url = _add_mailbox_calendar(user, mailbox)
    address = f"mailto:{room['email']}"
    event = personal.save_event(_booking("moved", user.email, address))

    target, response = _move(client, event, mailbox_url)
    assert response.status == 201
    data = _read_room(user, room["id"])
    assert f"ORGANIZER:mailto:{mailbox}" in data
    assert "STATUS:CANCELLED" not in data

    moved = client.calendar(url=mailbox_url).event_by_url(target)
    if busy:
        personal.save_event(_booking("busy", user.email, address, hour=12))
        calendar = icalendar.Calendar.from_ical(moved.data)
        [vevent] = calendar.walk("VEVENT")
        for name in ("DTSTART", "DTEND"):
            vevent[name].dt = vevent[name].dt.replace(hour=12)
        moved.data = calendar.to_ical().decode()
        moved.save()
    else:
        moved.delete()
    assert _read_room(user, room["id"]).count("STATUS:CANCELLED") == 1


def test_new_organizer_invites_a_removed_room_again() -> None:
    """The room has a cancelled copy with the previous organizer."""
    org = factories.OrganizationFactory(external_id="room-again")
    user, _, _ = _create_user_with_calendar(org, "room-again")
    room = ResourceService().create_resource(user, "Room", "ROOM")
    client = CalDAVHTTPClient().get_dav_client(user)
    mailbox = "room-again-mailbox@plugin-test.com"
    mailbox_url = _add_mailbox_calendar(user, mailbox)
    guest = "ATTENDEE:mailto:guest@guest.invalid"
    address = f"mailto:{room['email']}"

    booking = _booking("again", user.email, address, guest)
    event = client.principal().calendars()[0].save_event(booking)
    event.data = booking.replace(f"ATTENDEE:{address}\r\n", "")
    event.save()
    assert "STATUS:CANCELLED" in _read_room(user, room["id"])

    target, response = _move(client, event, mailbox_url)
    assert response.status == 201
    moved = client.calendar(url=mailbox_url).event_by_url(target)
    moved.data = _booking("again", mailbox, address, guest)
    moved.save()
    data = _read_room(user, room["id"])
    assert f"ORGANIZER:mailto:{mailbox}" in data
    assert "STATUS:CANCELLED" not in data
