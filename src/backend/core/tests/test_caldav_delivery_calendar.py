"""Tests for the calendar that gets a new invitation.

A mailbox gets the invitations in its calendar ``default``, or else in its
oldest calendar. A user gets them in the first calendar of the calendar
order.
"""

# pylint: disable=protected-access

import secrets

import pytest

from core import factories
from core.services.caldav_service import CalDAVHTTPClient, CalendarService
from core.tests.test_caldav_scheduling_identity import (
    DOMAIN,
    _add_mailbox_calendar,
    _event,
    _events,
)


def _set_calendar_order(client, url, order):
    """Set the calendar order of a calendar with a PROPPATCH, as the app does."""
    body = (
        '<?xml version="1.0"?>'
        '<D:propertyupdate xmlns:D="DAV:" xmlns:A="http://apple.com/ns/ical/">'
        f"<D:set><D:prop><A:calendar-order>{order}</A:calendar-order></D:prop></D:set>"
        "</D:propertyupdate>"
    )
    resp = client.request(
        str(url), "PROPPATCH", body, {"Content-Type": "application/xml; charset=utf-8"}
    )
    assert resp.status == 207, resp.status
    assert "200 OK" in resp.raw, resp.raw


def _mailbox_calendar_uris(caldav_db, mailbox):
    """Return the URIs of the calendars that the mailbox owns."""
    with caldav_db.cursor() as cur:
        cur.execute(
            "SELECT uri FROM calendarinstances WHERE principaluri = %s AND access = 1",
            (f"principals/mailboxes/{mailbox}",),
        )
        return {row[0] for row in cur.fetchall()}


@pytest.mark.django_db
@pytest.mark.xdist_group("caldav")
class TestDeliveryCalendar:
    """The choice of the calendar for a new invitation."""

    @staticmethod
    def _invite(member, mailbox):
        """Invite the mailbox from a calendar of the member. Return the UID."""
        service = CalendarService()
        personal_url = service._calendar_url(
            service.create_calendar(member, name="Personal")
        )
        uid = f"local-{secrets.token_hex(6)}"
        service._get_client(member).calendar(url=personal_url).save_event(
            _event(uid, member.email, mailbox)
        )
        return uid

    @staticmethod
    def _set_order(caldav_db, mailbox, orders):
        """Set the calendar order of the mailbox calendars, by URI."""
        with caldav_db.cursor() as cur:
            for uri, order in orders.items():
                cur.execute(
                    "UPDATE calendarinstances SET calendarorder = %s "
                    "WHERE principaluri = %s AND uri = %s",
                    (order, f"principals/mailboxes/{mailbox}", uri),
                )
                assert cur.rowcount == 1

    def test_invitation_goes_into_default_after_reorder(self, caldav_db):
        """The other mailbox calendar comes first in the order. An
        invitation still goes into the calendar ``default``."""
        member = factories.UserFactory(email=f"member-{secrets.token_hex(4)}@{DOMAIN}")
        mailbox = f"mailbox-{secrets.token_hex(4)}@{DOMAIN}"
        default_url = _add_mailbox_calendar(member, mailbox)
        other_url = _add_mailbox_calendar(member, mailbox)
        [other_uri] = _mailbox_calendar_uris(caldav_db, mailbox) - {"default"}
        self._set_order(caldav_db, mailbox, {"default": 5, other_uri: 0})

        uid = self._invite(member, mailbox)

        client = CalendarService()._get_client(member)
        assert len(_events(client, default_url, uid)) == 1
        assert not _events(client, other_url, uid)

    def test_invitation_goes_into_oldest_calendar_without_default(self, caldav_db):
        """The calendar ``default`` of the mailbox is deleted. An invitation
        goes into the oldest calendar, whatever the order."""
        member = factories.UserFactory(email=f"member-{secrets.token_hex(4)}@{DOMAIN}")
        mailbox = f"mailbox-{secrets.token_hex(4)}@{DOMAIN}"
        default_url = _add_mailbox_calendar(member, mailbox)
        older_url = _add_mailbox_calendar(member, mailbox)
        [older_uri] = _mailbox_calendar_uris(caldav_db, mailbox) - {"default"}
        newer_url = _add_mailbox_calendar(member, mailbox)
        [newer_uri] = _mailbox_calendar_uris(caldav_db, mailbox) - {
            "default",
            older_uri,
        }
        resp = CalDAVHTTPClient().internal_request(
            "DELETE",
            member,
            f"internal-api/calendars/{default_url.rstrip('/').rsplit('/', 1)[-1]}",
            json={"mailbox_email": mailbox},
        )
        assert resp.status_code in (200, 204), resp.text
        self._set_order(caldav_db, mailbox, {older_uri: 5, newer_uri: 0})

        uid = self._invite(member, mailbox)

        client = CalendarService()._get_client(member)
        assert len(_events(client, older_url, uid)) == 1
        assert not _events(client, newer_url, uid)

    def test_invitation_follows_the_order_of_user_calendars(self):
        """The user moves a newer calendar to the top of the list. An
        invitation to the user goes into this calendar."""
        member = factories.UserFactory(email=f"member-{secrets.token_hex(4)}@{DOMAIN}")
        organizer = factories.UserFactory(email=f"org-{secrets.token_hex(4)}@{DOMAIN}")
        service = CalendarService()
        older_url = service._calendar_url(service.create_calendar(member, name="Older"))
        newer_url = service._calendar_url(service.create_calendar(member, name="Newer"))
        client = service._get_client(member)
        for calendar in client.principal().calendars():
            _set_calendar_order(client, calendar.url, 10)
        _set_calendar_order(client, newer_url, 1)
        organizer_url = service._calendar_url(
            service.create_calendar(organizer, name="Personal")
        )
        uid = f"local-{secrets.token_hex(6)}"

        service._get_client(organizer).calendar(url=organizer_url).save_event(
            _event(uid, organizer.email, member.email)
        )

        assert len(_events(client, newer_url, uid)) == 1
        assert not _events(client, older_url, uid)
