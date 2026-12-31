# Invitations

How event invitations work end-to-end: creating, sending, responding,
updating, and cancelling.

## Architecture

```
Frontend (EventModal)
  → CalDAV proxy (Django)
    → SabreDAV (stores event, detects attendees)
      → HttpCallbackIMipPlugin (HTTP POST to Django)
        → CalendarInvitationService (sends email)
          → Attendee receives email
            → RSVP link or iTIP client response
              → RSVPConfirmView (Django) or CalDAV REPLY
                → PARTSTAT updated in event
                  → REPLY email to the organizer
```

## Creating an event with attendees

1. The user picks a suggestion or presses Enter to add typed addresses in
   `AttendeesSection`. If the user tries to save with a pending address,
   the form focuses the field and asks them to add or clear it.
2. `useEventForm.toIcsEvent()` serializes the event with `ATTENDEE`
   and `ORGANIZER` properties
3. `CalDavService.createEvent()` sends a PUT to CalDAV through the
   Django proxy
4. SabreDAV uses its `CALDAV_CALLBACK_BASE_URL` env var to call
   back to Django

The resulting `.ics` contains:

```ics
BEGIN:VEVENT
UID:abc-123
SUMMARY:Team Meeting
DTSTART:20260301T140000Z
DTEND:20260301T150000Z
ORGANIZER;CN=Alice:mailto:alice@example.com
ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:bob@example.com
SEQUENCE:0
END:VEVENT
```

## SabreDAV processing

When SabreDAV receives the event, three plugins run in order:

1. **CalendarSanitizerPlugin** (priority 85) — strips inline binary
   attachments (Outlook signatures), truncates oversized fields,
   enforces max resource size (1 MB default)
2. **AttendeeNormalizerPlugin** (priority 90) — lowercases emails,
   deduplicates attendees keeping the highest-priority PARTSTAT
   (ACCEPTED > TENTATIVE > DECLINED > NEEDS-ACTION)
3. **iMip scheduling** — detects attendees and creates a REQUEST
   message for each one

The scheduling message is routed by **HttpCallbackIMipPlugin**, which
POSTs to Django:

```
POST /api/v1.0/caldav-scheduling-callback/
X-LS-Api-Key: <shared secret>
X-LS-Sender: alice@example.com
X-LS-Recipient: bob@example.com
X-LS-Method: REQUEST
Content-Type: text/calendar

<serialized VCALENDAR>
```

## Sending invitation emails

`CalDAVSchedulingCallbackView` receives the callback and delegates to
`CalendarInvitationService.send_invitation()`.

Steps:

1. **Parse** — `ICalendarParser.parse()` extracts UID, summary,
   dates, organizer, attendee, location, description, sequence number
2. **Template selection** based on method and sequence:
   | Method | Sequence | Template |
   |--------|----------|----------|
   | REQUEST | 0 | `calendar_invitation.html` |
   | REQUEST | >0 | `calendar_invitation_update.html` |
   | CANCEL | any | `calendar_invitation_cancel.html` |
   | REPLY | any | `calendar_invitation_reply.html` |

   The REPLY email follows the PARTSTAT of the attendee. The subject,
   the banner and the sentence differ for ACCEPTED (green),
   DECLINED (red) and TENTATIVE (blue). Other answers get a neutral
   "Reply received" email. A REPLY with different answers for its
   occurrences gets the neutral email too.
3. **RSVP tokens** — for REQUEST emails, generates signed URLs:
   ```
   {APP_URL}/rsvp/?t=<signed>
   ```
   The email has one link per action (accepted, tentative, declined).
   `django.core.signing.TimestampSigner(salt="rsvp")` signs the token.
   The token contains
   `{u: uid, e: email, o: organizer, g: org id, a: action}`.
4. **ICS attachment** — if `CALENDAR_ITIP_ENABLED=True`, the
   attachment includes `METHOD:REQUEST` for iTIP-aware clients
   (Outlook, Apple Mail). If False (default), the METHOD is stripped
   and web RSVP links are used instead.
5. **Send** — multipart email with HTML + plain text + ICS attachment.
   Reply-To is set to the organizer's email.

## Responding to invitations

Two paths:

### Web RSVP (default)

Attendee clicks Accept / Maybe / Decline link in the email.

`RSVPConfirmView` handles `/rsvp/`:

1. `GET /rsvp/?t=...` renders a page that sends the POST with
   JavaScript. Without JavaScript, the page shows a submit button.
   GET-only previewers do not submit an RSVP.
2. `POST /rsvp/` checks the token signature (salt="rsvp")
3. The view calls `POST /internal-api/rsvp/` on SabreDAV. SabreDAV
   sets the attendee's `PARTSTAT` to ACCEPTED, TENTATIVE or DECLINED
   in the event of the organizer. It also updates at most one existing
   copy per attendee principal, and only the VEVENT with the UID, the
   organizer and the RECURRENCE-ID of the RSVP. A copy that does not
   match stays as it is
4. If the `PARTSTAT` changes, SabreDAV can return a REPLY in its
   response. The view queues the reply email to the organizer with
   `send_invitation_task`
5. The view renders a confirmation page

The internal API writes the event directly to the CalDAV backend, so
SabreDAV scheduling does not run. The internal API makes the REPLY
itself, with the iTIP broker. An unchanged answer gives no reply. A
failed reply does not undo the saved answer.

### iTIP client response

When `CALENDAR_ITIP_ENABLED=True`, email clients like Outlook or
Apple Calendar show native Accept/Decline buttons. The client sends
an iTIP REPLY directly to the CalDAV server, which triggers the same
callback flow.

## Updating an event

When an event with attendees is modified:

1. `CalDavService.updateEvent()` increments the `SEQUENCE` number
2. SabreDAV detects the change and creates REQUEST messages with the
   updated sequence
3. Attendees receive an update email
   (`calendar_invitation_update.html`)

For a plain series, a write that only adds a copy of one date with an
attendee's answer sends no update email (see `HttpCallbackIMipPlugin`).
Other writes use the usual scheduling rules.

## Cancelling an event

When an event with attendees is deleted:

1. SabreDAV creates CANCEL messages for each attendee
2. Attendees receive a cancellation email
   (`calendar_invitation_cancel.html`)

A client can also cancel one date of a series with `STATUS:CANCELLED` on
that date. Attendees of the other dates receive an update, and can still
reply. An attendee of only that date receives a cancellation. When the main
event of the series has `STATUS:CANCELLED`, the full series is cancelled (see
`ITipBroker`).

An attendee can be invited to only some dates of a series. When this attendee
loses the last active date, they receive one cancellation for each date that was
active. It has the `RECURRENCE-ID`, the title and the time of their previous
invitation. If one date stays active, they receive an update instead.

## Hidden guest list

The organizer can hide the guest list from the guests. The event then
has this property on its VEVENT:

```ics
X-JMAP-HIDE-ATTENDEES:TRUE
```

The name comes from `hideAttendees` in JMAP Calendars. No iCalendar
standard covers this. RFC 5546 §6.3 allows an organizer to send each
attendee a message that lists only this attendee.

- **Messages to the guests.** `ITipBroker` removes the other attendees from
  each message that the organizer sends: the email, its ICS attachment,
  and the copy that goes into the calendar of a guest on this server. The
  message keeps the recipient, the organizer and the attendees with
  `CUTYPE=ROOM` or `CUTYPE=RESOURCE`. An `EMAIL` alarm keeps only these
  addresses too, and goes away if none is left. So do `DELEGATED-FROM`,
  `DELEGATED-TO` and `MEMBER` on the attendees that stay. The copy of a
  guest on this server keeps its alarms on an update, without the
  addresses that the guest must not see.
- **The whole meeting.** The server hides the list when any VEVENT of the
  meeting has the property. The app writes the setting on every VEVENT,
  also when the organizer edits or removes only some occurrences. Each
  message has it on every VEVENT, also for a guest invited only to some
  occurrences.
- **Change of the setting.** A change of the setting alone sends no email,
  also when the organizer changes it from the edit of one occurrence,
  whatever the recurrence rule. A save keeps the stored setting unless
  the user changes it in the form, also when another edit changed it
  while the form was open. A move of the meeting to a calendar with
  another identity sends the update at once: the app writes a new hidden
  setting before the move.
  SabreDAV delivers each message on this server also when the change is
  not significant, so the copies of the guests on this server follow the
  setting. An email that is already sent keeps the list, and so does a
  message already in the scheduling inbox of a guest on this server.
- **Calendar sharing does not change.** The people who can view the details
  of the event in the calendar of the organizer see the list there. A
  guest who can see the details only because it is a guest (a freebusy
  share, or a read-only share of a private or confidential event) sees
  what its invitation shows, and cannot copy the event. The event form
  names the guests who can view the list in the calendar.
- **Subscription URL.** The iCal feed of a calendar exports the events as
  its owner sees them, so with the guest lists. Anyone with the URL sees
  them.
- **Searches on a shared calendar.** On a read-only or freebusy share, the
  server matches the filters of a `calendar-query` against the events as
  the sharee sees them, so a search cannot find the hidden guests.
- **Other apps** can drop the property when they edit the event of the
  organizer. The next update then shows the list to the guests.
  Thunderbird keeps it.
- **Thunderbird** stores this choice in `X-MOZ-SEND-INVITATIONS-UNDISCLOSED`,
  but only when it sends the invitations itself, so not on this server.
  An import of an ICS file converts `TRUE` to `X-JMAP-HIDE-ATTENDEES:TRUE`
  and drops the property. Other writes leave it as it is.
- **Google Calendar** does not export this setting in ICS. An import does
  not hide the list.

## Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `CALDAV_URL` | `http://caldav:80` | Internal CalDAV server URL |
| `CALDAV_INBOUND_API_KEY` | None | API key for callbacks from CalDAV |
| `CALDAV_OUTBOUND_API_KEY` | None | API key for requests to CalDAV |
| `CALDAV_CALLBACK_BASE_URL` | **required** | Base URL for CalDAV→Django callbacks (e.g. `http://backend:8000`). Set on the CalDAV container. |
| `CALENDAR_ITIP_ENABLED` | False | Use iTIP METHOD headers in ICS attachments |
| `CALENDAR_INVITATION_FROM_EMAIL` | `DEFAULT_FROM_EMAIL` | Sender address for invitation emails |
| `APP_NAME` | `None` | Product name in emails. If it is not set, emails use the translated `app_title` ("Calendriers", "Calendars", "Kalenders") |
| `APP_URL` | `""` | Public URL of the backend. Required: the RSVP links and the images in emails are built from it |
| `EMAIL_LOGO_IMG` | `None` | URL of the logo in emails. Empty: the Calendriers logo from `APP_URL/static/images/` |
| `EMAIL_FOOTER_IMG` | `None` | URL of the footer image in emails, shown 160px wide. Empty: no footer |

## Key files

| Area | Path |
|------|------|
| Attendee UI | `src/frontend/.../event-modal-sections/AttendeesSection.tsx` |
| Event form | `src/frontend/.../scheduler/hooks/useEventForm.ts` |
| CalDAV client | `src/frontend/.../services/dav/CalDavService.ts` |
| CalDAV proxy | `src/backend/core/api/viewsets_caldav.py` |
| Scheduling callback | `src/backend/core/api/viewsets_caldav.py` (`CalDAVSchedulingCallbackView`) |
| RSVP handler | `src/backend/core/api/viewsets_rsvp.py` |
| Email service | `src/backend/core/services/calendar_invitation_service.py` |
| ICS parser | `src/backend/core/services/calendar_invitation_service.py` (`ICalendarParser`) |
| Email templates | `src/backend/core/templates/emails/calendar_invitation*.html` |
| Email images | `src/backend/core/static/images/` (served from `APP_URL/static/images/`) |
| SabreDAV sanitizer | `src/caldav/src/CalendarSanitizerPlugin.php` |
| SabreDAV attendee dedup | `src/caldav/src/AttendeeNormalizerPlugin.php` |
| SabreDAV callback plugin | `src/caldav/src/HttpCallbackIMipPlugin.php` |
| Hidden guest list | `src/caldav/src/HiddenGuestList.php`, `src/caldav/src/ITipBroker.php` |

## Future: Messages mail client integration

La Suite includes a Messages mail client (based on an open-source
webmail). Future integration would allow:

- **Inline RSVP** — render Accept/Decline buttons directly in the
  Messages UI when an email contains a `text/calendar` attachment with
  `METHOD:REQUEST`
- **Calendar preview** — show event details (date, time, location)
  extracted from the ICS attachment without opening the full calendar
- **Auto-add to calendar** — accepted events automatically appear in
  the user's Calendars calendar via a shared CalDAV backend
- **Status sync** — PARTSTAT changes in Messages propagate to
  Calendars and vice versa

This requires Messages to support iTIP processing
(`CALENDAR_ITIP_ENABLED=True`) and share the same CalDAV/auth
infrastructure.
