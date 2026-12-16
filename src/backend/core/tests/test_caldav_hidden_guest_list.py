"""Tests for the hidden guest list of a meeting (X-JMAP-HIDE-ATTENDEES).

Each guest gets a message that lists only the guest, the organizer and the
rooms. This applies to the email and to the copy in the calendar of a
guest on this server.
"""

# pylint: disable=protected-access

import html
import json
import re
import secrets
import threading
import time
from datetime import datetime
from types import SimpleNamespace

import pytest

from caldav.lib.error import AuthorizationError
from core import factories
from core.services.caldav_service import CalendarService
from core.services.import_service import ICSImportService
from core.services.resource_service import ResourceService
from core.tests.test_caldav_scheduling import _wait_for_callbacks, create_test_server
from core.tests.test_caldav_scheduling_identity import _copy, _events, _put

DOMAIN = "hidden-guests.test"
ROOM = "room-1@rooms.hidden-guests.test"
HIDDEN = "X-JMAP-HIDE-ATTENDEES:TRUE"


@pytest.fixture(name="callbacks")
def fixture_callbacks():
    """Run the scheduling callback server and return the received callbacks."""
    server, _port, callback_data = create_test_server()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    time.sleep(0.5)
    yield callback_data
    server.shutdown()
    server.server_close()


@pytest.fixture(name="ctx")
def fixture_ctx():
    """An organizer, a guest with a calendar on this server and 2 externals."""
    service = CalendarService()
    org = factories.OrganizationFactory()
    organizer = factories.UserFactory(
        email=f"org-{secrets.token_hex(4)}@{DOMAIN}", organization=org
    )
    guest = factories.UserFactory(
        email=f"guest-{secrets.token_hex(4)}@{DOMAIN}", organization=org
    )
    guest_path = service.create_calendar(guest, name="Personal")
    caldav_path = service.create_calendar(organizer, name="Personal")
    return SimpleNamespace(
        organizer=organizer,
        guest=guest,
        caldav_path=caldav_path,
        calendar_url=service._calendar_url(caldav_path),
        guest_calendar_url=service._calendar_url(guest_path),
        organizer_client=service._get_client(organizer),
        guest_client=service._get_client(guest),
        guests=[
            guest.email,
            f"ext-{secrets.token_hex(4)}@external-a.test",
            f"ext-{secrets.token_hex(4)}@external-b.test",
        ],
        uid=f"hidden-{secrets.token_hex(6)}",
    )


def _unfold(data):
    return re.sub(r"\r?\n[ \t]", "", data)


def _attendees(data):
    """Return the attendee emails of each VEVENT."""
    return [
        sorted(
            line.rsplit(":", 1)[-1].lower()
            for line in vevent.splitlines()
            if line.startswith("ATTENDEE")
        )
        for vevent in _unfold(data).split("BEGIN:VEVENT")[1:]
    ]


def _attendees_by_uid(data):
    """Return the attendee emails of each VEVENT, by UID."""
    return {
        re.search(r"^UID:(.*)$", vevent, re.M).group(1).strip(): attendees
        for vevent, attendees in zip(
            _unfold(data).split("BEGIN:VEVENT")[1:], _attendees(data), strict=True
        )
    }


def _vevent(ctx, *lines, guests=None):
    stamp = datetime.now().strftime("%Y%m%dT%H%M%SZ")
    return (
        "BEGIN:VEVENT\r\n"
        f"UID:{ctx.uid}\r\nDTSTAMP:{stamp}\r\n"
        + "".join(f"{line}\r\n" for line in lines)
        + "SUMMARY:Hidden guests\r\n"
        f"ORGANIZER:mailto:{ctx.organizer.email}\r\n"
        + "".join(
            f"ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{guest}\r\n"
            for guest in (ctx.guests if guests is None else guests)
        )
        + f"ATTENDEE;CUTYPE=ROOM;PARTSTAT=NEEDS-ACTION:mailto:{ROOM}\r\n"
        "END:VEVENT\r\n"
    )


def _calendar(*vevents):
    return (
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//Hidden//EN\r\n"
        + "".join(vevents)
        + "END:VCALENDAR\r\n"
    )


def _meeting(ctx, *lines, sequence=0):
    return _calendar(
        _vevent(
            ctx,
            "DTSTART:20990301T100000Z",
            "DTEND:20990301T110000Z",
            f"SEQUENCE:{sequence}",
            *lines,
        )
    )


def _save(ctx, ics):
    _put(ctx.organizer_client, f"{ctx.calendar_url}{ctx.uid}.ics", ics)


def _requests(callbacks, count):
    _wait_for_callbacks(callbacks, expected_count=count)
    requests = list(callbacks["requests"])
    assert len(requests) == count, [r["headers"] for r in requests]
    return {
        r["headers"]["X-LS-Recipient"].removeprefix("mailto:").lower(): r
        for r in requests
    }


@pytest.mark.django_db
@pytest.mark.xdist_group("caldav")
class TestHiddenGuestList:
    """A meeting that hides its guest list."""

    def test_each_guest_sees_only_itself_and_the_room(self, ctx, callbacks):
        """Each email and the local copy list only the guest and the room."""
        _save(ctx, _meeting(ctx, HIDDEN))

        requests = _requests(callbacks, len(ctx.guests) + 1)
        for recipient, request in requests.items():
            assert request["headers"]["X-LS-Method"] == "REQUEST"
            assert _attendees(request["body"]) == [sorted({recipient, ROOM})]
            assert HIDDEN in _unfold(request["body"])

        copy = _copy(ctx.guest_client, ctx.uid).data
        assert _attendees(copy) == [sorted([ctx.guest.email, ROOM])]
        assert HIDDEN in _unfold(copy)

        [meeting] = _events(ctx.organizer_client, ctx.calendar_url, ctx.uid)
        assert _attendees(meeting) == [sorted([*ctx.guests, ROOM])]

    def test_visible_list_goes_to_every_guest(self, ctx, callbacks):
        """Without the setting, every guest sees the whole list."""
        _save(ctx, _meeting(ctx))

        everyone = sorted([*ctx.guests, ROOM])
        for request in _requests(callbacks, len(ctx.guests) + 1).values():
            assert _attendees(request["body"]) == [everyone]
        assert _attendees(_copy(ctx.guest_client, ctx.uid).data) == [everyone]

    def test_hiding_later_sends_no_email_but_updates_local_copies(self, ctx, callbacks):
        """Hiding the list of a sent meeting emails nobody."""
        _save(ctx, _meeting(ctx))
        _requests(callbacks, len(ctx.guests) + 1)
        callbacks["requests"].clear()

        _save(ctx, _meeting(ctx, HIDDEN, sequence=1))

        # The callback runs during the PUT, so it would be there already.
        assert not callbacks["requests"]
        copy = _copy(ctx.guest_client, ctx.uid).data
        assert _attendees(copy) == [sorted([ctx.guest.email, ROOM])]
        assert HIDDEN in _unfold(copy)

    def test_showing_again_sends_no_email_but_updates_local_copies(
        self, ctx, callbacks
    ):
        """Showing the list again emails nobody."""
        _save(ctx, _meeting(ctx, HIDDEN))
        _requests(callbacks, len(ctx.guests) + 1)
        callbacks["requests"].clear()

        _save(ctx, _meeting(ctx, sequence=1))

        assert not callbacks["requests"]
        everyone = sorted([*ctx.guests, ROOM])
        assert _attendees(_copy(ctx.guest_client, ctx.uid).data) == [everyone]

    def test_next_update_hides_the_list(self, ctx, callbacks):
        """After a silent change of the setting, the next email follows it."""
        _save(ctx, _meeting(ctx))
        _requests(callbacks, len(ctx.guests) + 1)
        _save(ctx, _meeting(ctx, HIDDEN, sequence=1))
        callbacks["requests"].clear()

        _save(
            ctx,
            _meeting(ctx, HIDDEN, sequence=2).replace(
                "SUMMARY:Hidden guests", "SUMMARY:Renamed"
            ),
        )

        requests = _requests(callbacks, len(ctx.guests) + 1)
        for recipient, request in requests.items():
            assert request["headers"]["X-LS-Method"] == "REQUEST"
            assert _attendees(request["body"]) == [sorted({recipient, ROOM})]

    def test_every_occurrence_is_filtered(self, ctx, callbacks):
        """A moved occurrence without the property is filtered too."""
        master = _vevent(
            ctx,
            "DTSTART:20990301T100000Z",
            "DTEND:20990301T110000Z",
            "RRULE:FREQ=DAILY;COUNT=3",
            HIDDEN,
        )
        moved = _vevent(
            ctx,
            "RECURRENCE-ID:20990302T100000Z",
            "DTSTART:20990302T140000Z",
            "DTEND:20990302T150000Z",
        )

        _save(ctx, _calendar(master, moved))

        requests = _requests(callbacks, len(ctx.guests) + 1)
        for recipient, request in requests.items():
            expected = sorted({recipient, ROOM})
            assert _attendees(request["body"]) == [expected, expected]

    def test_guest_answer_reaches_the_organizer(self, ctx, callbacks):
        """The answer of a guest keeps the full list of the organizer."""
        _save(ctx, _meeting(ctx, HIDDEN))
        _requests(callbacks, len(ctx.guests) + 1)
        copy = _copy(ctx.guest_client, ctx.uid)

        _put(
            ctx.guest_client,
            copy.url,
            _unfold(copy.data).replace(
                f"PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{ctx.guest.email}",
                f"PARTSTAT=ACCEPTED:mailto:{ctx.guest.email}",
            ),
        )

        [meeting] = _events(ctx.organizer_client, ctx.calendar_url, ctx.uid)
        meeting = _unfold(meeting)
        assert _attendees(meeting) == [sorted([*ctx.guests, ROOM])]
        assert re.search(
            rf"ATTENDEE;PARTSTAT=ACCEPTED[^:]*:mailto:{re.escape(ctx.guest.email)}",
            meeting,
        )

    @pytest.mark.parametrize("value", ["TRUE", "FALSE"])
    def test_import_converts_the_thunderbird_property(self, ctx, value):
        """An import replaces the Thunderbird property: TRUE hides the list."""
        ics = _meeting(ctx, f"X-MOZ-SEND-INVITATIONS-UNDISCLOSED:{value}")

        result = ICSImportService().import_events(
            ctx.organizer, ctx.caldav_path, ics.encode()
        )

        assert result.imported_count == 1
        [meeting] = _events(ctx.organizer_client, ctx.calendar_url, ctx.uid)
        assert (HIDDEN in _unfold(meeting)) is (value == "TRUE")
        assert "X-MOZ-SEND-INVITATIONS-UNDISCLOSED" not in meeting

    def test_organizer_listed_as_attendee_stays(self, ctx, callbacks):
        """The organizer stays in each message, also as an attendee."""
        organizer = ctx.organizer.email
        _save(
            ctx, _meeting(ctx, HIDDEN, f"ATTENDEE;PARTSTAT=ACCEPTED:mailto:{organizer}")
        )

        for recipient, request in _requests(callbacks, len(ctx.guests) + 1).items():
            assert _attendees(request["body"]) == [sorted({recipient, organizer, ROOM})]

    def test_email_alarm_lists_only_visible_addresses(self, ctx, callbacks):
        """An EMAIL alarm keeps the visible addresses. An alarm that emails
        only hidden guests goes away."""
        organizer = ctx.organizer.email
        _save(
            ctx,
            _meeting(
                ctx,
                HIDDEN,
                "BEGIN:VALARM",
                "ACTION:EMAIL",
                "TRIGGER:-PT30M",
                "SUMMARY:Soon",
                "DESCRIPTION:Soon",
                f"ATTENDEE:mailto:{organizer}",
                f"ATTENDEE:mailto:{ctx.guests[1]}",
                "END:VALARM",
                "BEGIN:VALARM",
                "ACTION:EMAIL",
                "TRIGGER:-PT10M",
                "SUMMARY:Now",
                "DESCRIPTION:Now",
                f"ATTENDEE:mailto:{ctx.guests[2]}",
                "END:VALARM",
            ),
        )

        requests = _requests(callbacks, len(ctx.guests) + 1)
        for recipient, request in requests.items():
            body = _unfold(request["body"]).lower()
            for guest in ctx.guests:
                if guest != recipient:
                    assert guest.lower() not in body, (recipient, guest)
        body = _unfold(requests[ROOM]["body"])
        assert body.count("BEGIN:VALARM") == 1
        assert f"ATTENDEE:mailto:{organizer}" in body

    def test_hiding_from_an_occurrence_sends_no_email(self, ctx, callbacks):
        """The app hides the list of the whole meeting from the edit of an
        occurrence: it adds a copy of this occurrence. This emails nobody."""
        times = ("DTSTART:20990301T100000Z", "DTEND:20990301T110000Z")
        rule = "RRULE:FREQ=DAILY;COUNT=3"
        _save(ctx, _calendar(_vevent(ctx, *times, rule, "SEQUENCE:0")))
        _requests(callbacks, len(ctx.guests) + 1)
        callbacks["requests"].clear()

        occurrence = _vevent(
            ctx,
            "RECURRENCE-ID:20990302T100000Z",
            "DTSTART:20990302T100000Z",
            "DTEND:20990302T110000Z",
            "SEQUENCE:1",
            HIDDEN,
        )
        _save(
            ctx, _calendar(_vevent(ctx, *times, rule, "SEQUENCE:1", HIDDEN), occurrence)
        )

        assert not callbacks["requests"]
        expected = sorted([ctx.guest.email, ROOM])
        assert _attendees(_copy(ctx.guest_client, ctx.uid).data) == [expected, expected]

    def test_guest_of_one_occurrence_sees_only_itself(self, ctx, callbacks):
        """A guest invited to one occurrence only gets it filtered too."""
        externals = ctx.guests[1:]
        master = _vevent(
            ctx,
            "DTSTART:20990301T100000Z",
            "DTEND:20990301T110000Z",
            "RRULE:FREQ=DAILY;COUNT=3",
            HIDDEN,
            guests=externals,
        )
        moved = _vevent(
            ctx,
            "RECURRENCE-ID:20990302T100000Z",
            "DTSTART:20990302T140000Z",
            "DTEND:20990302T150000Z",
            HIDDEN,
        )

        _save(ctx, _calendar(master, moved))

        requests = _requests(callbacks, len(ctx.guests) + 1)
        assert _attendees(requests[ctx.guest.email]["body"]) == [
            sorted([ctx.guest.email, ROOM])
        ]
        copy = _copy(ctx.guest_client, ctx.uid).data
        assert _attendees(copy) == [sorted([ctx.guest.email, ROOM])]

    def test_answer_does_not_reach_another_guest(self, ctx, callbacks):
        """The answer of a guest updates the meeting of the organizer, not
        the copy of another guest on this server."""
        service = CalendarService()
        other = factories.UserFactory(
            email=f"other-{secrets.token_hex(4)}@{DOMAIN}",
            organization=ctx.organizer.organization,
        )
        service.create_calendar(other, name="Personal")
        other_client = service._get_client(other)
        ctx.guests.append(other.email)
        _save(ctx, _meeting(ctx, HIDDEN))
        _requests(callbacks, len(ctx.guests) + 1)
        copy = _copy(ctx.guest_client, ctx.uid)

        _put(
            ctx.guest_client,
            copy.url,
            _unfold(copy.data).replace(
                f"PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{ctx.guest.email}",
                f"PARTSTAT=ACCEPTED:mailto:{ctx.guest.email}",
            ),
        )

        other_copy = _copy(other_client, ctx.uid).data
        assert _attendees(other_copy) == [sorted([other.email, ROOM])]
        assert ctx.guest.email.lower() not in other_copy.lower()

    def test_resource_stays_visible(self, ctx, callbacks):
        """A resource of this server stays in each message, and its own copy
        lists no guest."""
        resource = ResourceService().create_resource(
            ctx.organizer, "Projector", "RESOURCE"
        )
        _save(
            ctx,
            _meeting(
                ctx,
                HIDDEN,
                f"ATTENDEE;CUTYPE=RESOURCE;PARTSTAT=NEEDS-ACTION:mailto:{resource['email']}",
            ),
        )

        _wait_for_callbacks(callbacks, expected_count=len(ctx.guests) + 1)
        requests = _requests(callbacks, len(callbacks["requests"]))
        everyone = {*ctx.guests, ROOM, resource["email"]}
        for recipient, request in requests.items():
            assert recipient in everyone
            assert _attendees(request["body"]) == [
                sorted({recipient, ROOM, resource["email"]})
            ]
        copy = _copy(ctx.guest_client, ctx.uid).data
        assert _attendees(copy) == [sorted([ctx.guest.email, ROOM, resource["email"]])]
        [resource_copy] = _events(
            ctx.organizer_client,
            CalendarService()._calendar_url(f"/{resource['calendar_uri']}"),
            ctx.uid,
        )
        assert _attendees(resource_copy) == [sorted([ROOM, resource["email"]])]

    def test_cancel_lists_only_the_guest(self, ctx, callbacks):
        """The deletion of the meeting cancels it for each guest alone."""
        _save(ctx, _meeting(ctx, HIDDEN))
        _requests(callbacks, len(ctx.guests) + 1)
        callbacks["requests"].clear()

        ctx.organizer_client.request(f"{ctx.calendar_url}{ctx.uid}.ics", "DELETE")

        for recipient, request in _requests(callbacks, len(ctx.guests) + 1).items():
            assert request["headers"]["X-LS-Method"] == "CANCEL"
            assert _attendees(request["body"]) == [[recipient]]


def _share(ctx, privilege):
    """Share the calendar of the organizer with the guest, and return the
    URL of the shared calendar for the guest. The privilege is read or
    freebusy."""
    access = (
        "<LS:share-access>freebusy</LS:share-access>" if privilege == "freebusy" else ""
    )
    before = {str(c.url) for c in ctx.guest_client.principal().calendars()}
    resp = ctx.organizer_client.request(
        str(ctx.calendar_url),
        "POST",
        '<?xml version="1.0" encoding="utf-8"?>'
        '<CS:share xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/" '
        'xmlns:LS="http://lasuite.numerique.gouv.fr/ns/">'
        f"<CS:set><D:href>mailto:{ctx.guest.email}</D:href>{access}<CS:read/></CS:set>"
        "</CS:share>",
        {"Content-Type": "application/xml; charset=utf-8"},
    )
    assert resp.status in (200, 204), resp.status
    [shared] = [
        str(c.url)
        for c in ctx.guest_client.principal().calendars()
        if str(c.url) not in before
    ]
    return shared


def _query(client, calendar_url, condition):
    """Run a calendar-query for the VEVENTs that match the condition."""
    return client.request(
        str(calendar_url),
        "REPORT",
        '<?xml version="1.0" encoding="utf-8"?>'
        '<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">'
        "<D:prop><D:getetag/></D:prop>"
        '<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">'
        f"{condition}</C:comp-filter></C:comp-filter></C:filter>"
        "</C:calendar-query>",
        {"Content-Type": "application/xml; charset=utf-8", "Depth": "1"},
    )


@pytest.mark.django_db
@pytest.mark.xdist_group("caldav")
class TestHiddenGuestListOnSharedCalendar:
    """A guest who can also read the calendar of the organizer."""

    def test_freebusy_sharee_sees_only_its_invitation(self, ctx):
        """A freebusy share shows the event only because of the invitation."""
        shared = _share(ctx, "freebusy")
        _save(ctx, _meeting(ctx, HIDDEN))

        [meeting] = _events(ctx.guest_client, shared, ctx.uid)
        assert "SUMMARY:Hidden guests" in _unfold(meeting)
        assert _attendees(meeting) == [sorted([ctx.guest.email, ROOM])]

    def test_read_sharee_of_confidential_meeting_sees_only_its_invitation(self, ctx):
        """A read share masks a confidential event, so the same applies."""
        shared = _share(ctx, "read")
        _save(ctx, _meeting(ctx, HIDDEN, "CLASS:CONFIDENTIAL"))

        [meeting] = _events(ctx.guest_client, shared, ctx.uid)
        assert "SUMMARY:Hidden guests" in _unfold(meeting)
        assert _attendees(meeting) == [sorted([ctx.guest.email, ROOM])]

        resp = ctx.guest_client.request(f"{shared}{ctx.uid}.ics")
        assert resp.status == 200
        assert _attendees(resp.raw) == [sorted([ctx.guest.email, ROOM])]

    def test_read_sharee_of_public_meeting_sees_the_list(self, ctx):
        """A read share shows a public event in full, with its guest list."""
        shared = _share(ctx, "read")
        _save(ctx, _meeting(ctx, HIDDEN))

        [meeting] = _events(ctx.guest_client, shared, ctx.uid)
        assert _attendees(meeting) == [sorted([*ctx.guests, ROOM])]

    def test_export_hides_only_the_guests_of_the_hidden_meeting(self, ctx):
        """The ICS export merges the events of the calendar. A meeting that
        shows its guest list keeps it."""
        shared = _share(ctx, "read")
        _save(ctx, _meeting(ctx, HIDDEN, "CLASS:CONFIDENTIAL"))
        shown = SimpleNamespace(**{**vars(ctx), "uid": f"shown-{secrets.token_hex(6)}"})
        _save(shown, _meeting(shown, "CLASS:CONFIDENTIAL"))

        resp = ctx.guest_client.request(f"{shared}?export")

        assert resp.status == 200
        assert _attendees_by_uid(resp.raw) == {
            ctx.uid: sorted([ctx.guest.email, ROOM]),
            shown.uid: sorted([*ctx.guests, ROOM]),
        }

    def test_jcal_answer_is_filtered(self, ctx):
        """A GET in jCal is masked and filtered like a GET in iCalendar."""
        shared = _share(ctx, "read")
        _save(ctx, _meeting(ctx, HIDDEN, "CLASS:CONFIDENTIAL"))
        private = SimpleNamespace(
            **{**vars(ctx), "uid": f"private-{secrets.token_hex(6)}"}
        )
        _save(
            private,
            _calendar(
                _vevent(
                    private,
                    "DTSTART:20990301T100000Z",
                    "DTEND:20990301T110000Z",
                    "CLASS:PRIVATE",
                    guests=ctx.guests[1:],
                )
            ),
        )
        jcal = {"Accept": "application/calendar+json"}

        resp = ctx.guest_client.request(f"{shared}{ctx.uid}.ics", "GET", "", jcal)

        assert resp.status == 200
        assert "application/calendar+json" in resp.headers["Content-Type"]
        [vevent] = json.loads(resp.raw)[2]
        attendees = sorted(
            p[3].removeprefix("mailto:") for p in vevent[1] if p[0] == "attendee"
        )
        assert attendees == sorted([ctx.guest.email, ROOM])

        resp = ctx.guest_client.request(f"{shared}{private.uid}.ics", "GET", "", jcal)

        assert resp.status == 200
        json.loads(resp.raw)
        assert "Hidden guests" not in resp.raw
        assert ctx.guests[1] not in resp.raw

        resp = ctx.guest_client.request(f"{shared}?export&accept=jcal")

        assert resp.status == 200
        assert "Hidden guests" in resp.raw
        for external in ctx.guests[1:]:
            assert external not in resp.raw

    def test_sync_report_is_filtered(self, ctx):
        """A sync-collection report gives the data of the events filtered."""
        shared = _share(ctx, "freebusy")
        _save(ctx, _meeting(ctx, HIDDEN))

        resp = ctx.guest_client.request(
            shared,
            "REPORT",
            '<?xml version="1.0" encoding="utf-8"?>'
            '<D:sync-collection xmlns:D="DAV:" '
            'xmlns:C="urn:ietf:params:xml:ns:caldav">'
            "<D:sync-token/><D:sync-level>1</D:sync-level>"
            "<D:prop><C:calendar-data/></D:prop></D:sync-collection>",
            {"Content-Type": "application/xml; charset=utf-8"},
        )

        assert resp.status == 207
        data = html.unescape(resp.raw)
        assert "SUMMARY:Hidden guests" in _unfold(data)
        assert _attendees(data) == [sorted([ctx.guest.email, ROOM])]

    @pytest.mark.parametrize(
        "condition",
        [
            '<C:prop-filter name="ATTENDEE"><C:text-match>ext-</C:text-match>'
            "</C:prop-filter>",
            '<C:prop-filter name="SUMMARY"><C:text-match>Hidden</C:text-match>'
            "</C:prop-filter>",
            '<C:prop-filter name="UID"><C:param-filter name="X-A">'
            "<C:is-not-defined/></C:param-filter></C:prop-filter>",
            '<C:comp-filter name="VALARM"/>',
        ],
    )
    def test_query_on_the_content_is_refused(self, ctx, condition):
        """A query that matches the stored event would reveal the guests."""
        shared = _share(ctx, "freebusy")
        _save(ctx, _meeting(ctx, HIDDEN))

        with pytest.raises(AuthorizationError, match="Forbidden"):
            _query(ctx.guest_client, shared, condition)

        resp = _query(ctx.organizer_client, ctx.calendar_url, condition)
        assert resp.status == 207

    @pytest.mark.parametrize("share", ["freebusy", "read"])
    def test_query_by_time_range_or_uid_works(self, ctx, share):
        """The app finds the events by time range and by UID."""
        shared = _share(ctx, share)
        _save(ctx, _meeting(ctx, HIDDEN))

        for condition in [
            '<C:time-range start="20990301T000000Z" end="20990302T000000Z"/>',
            f'<C:prop-filter name="UID"><C:text-match collation="i;octet">{ctx.uid}'
            "</C:text-match></C:prop-filter>",
        ]:
            resp = _query(ctx.guest_client, shared, condition)
            assert resp.status == 207
            assert ctx.uid in resp.raw

    def test_guest_cannot_copy_the_meeting(self, ctx):
        """A COPY would read the stored event with the whole guest list."""
        shared = _share(ctx, "read")
        _save(ctx, _meeting(ctx, HIDDEN, "CLASS:CONFIDENTIAL"))

        with pytest.raises(AuthorizationError, match="Forbidden"):
            ctx.guest_client.request(
                f"{shared}{ctx.uid}.ics",
                "COPY",
                "",
                {"Destination": f"{ctx.guest_calendar_url}copy.ics", "Overwrite": "T"},
            )
