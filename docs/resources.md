# Resources

A resource is something that people book for an event, such as a meeting room, a
vehicle or a projector. A user books a resource when they add it as an attendee.
The CalDAV server then accepts or declines the booking.

There are two types, from the `CUTYPE` parameter of RFC 5545: `ROOM` for rooms,
and `RESOURCE` for all other equipment.

## What users can do

- **Organization admins** (`can_admin`, see [entitlements.md](entitlements.md))
  create and delete resources on the `/resources` page. A resource has only a
  name and a type. `FEATURE_ADMIN_RESOURCES=False` hides this page, but does not
  disable the API.
- **All users** add the resources of their organization in the event form. The
  "Find a time" section shows when a resource is busy.
- **Users of other CalDAV clients** add the address of the resource as an
  attendee. A client that supports `principal-property-search` (RFC 3744) can
  also find the resources of the organization.

## How a resource is stored

Resources are only in SabreDAV. Django has no model for them.

| Item | Value |
|---|---|
| Principal | `principals/resources/{id}` |
| Calendar | `calendars/resources/{id}/default/` |
| Address | `{id}@{RESOURCE_EMAIL_DOMAIN}` |
| Type | `calendar_user_type` column of `principals` |
| Organization | `org_id` column of `principals` |

A resource has exactly one calendar. `ResourceAutoSchedulePlugin` refuses
`MKCALENDAR` for resources.

### Address

CalDAV identifies each attendee with a `mailto:` address. The address of a
resource is only an identifier, not a mailbox. It contains the ID and not the
name or the organization, so that it stays the same if they change.

Set `RESOURCE_EMAIL_DOMAIN` to a subdomain that you control and that has no
mailboxes, for example `resource.calendar.example.com`. Guests from outside can
see this address in the invitation. The default domain is `resource.invalid`.

## Create and delete

```
POST   /api/v1.0/resources/        {"name": "Room 101", "resource_type": "ROOM"}
DELETE /api/v1.0/resources/{id}/
```

The two requests need `can_admin`. Django calls `/internal-api/resources/` on
the CalDAV server, which creates or deletes the principal and its calendar.

A deletion does not change the events of the users. They keep the address of the
deleted resource as an attendee.

## Booking

`ResourceAutoSchedulePlugin` receives each invitation to a resource. It runs
before SabreDAV writes the event to the calendar of the resource:

- **Accepted**: the event goes to the calendar of the resource.
- **Declined**: the event does not go to this calendar. The resource gets
  `SCHEDULE-STATUS=3.0` on the event of the organizer.

The plugin declines all invitations from another organization. For the other
invitations, the answer depends on the mode of the resource:

| Mode | Answer |
|---|---|
| `automatic` (default) | Accept if the resource is free, decline if it is busy |
| `accept-always` | Accept |
| `decline-always` | Decline |
| `manual` | No answer. The event does not go to the calendar of the resource |

The mode is the `{urn:lasuite:calendars}auto-schedule-mode` property of the
principal, in the `propertystorage` table. No page or API can change it: the
CalDAV server refuses a `PROPPATCH` on a resource.

### Conflicts

In `automatic` mode, the plugin compares the times of the new event with the
times of the events in the calendar of the resource:

1. One query selects the events that can overlap.
2. The plugin expands the dates of these events.
3. The first overlap is a conflict.

The plugin checks each date of a series, for one year. If one date is busy, the
resource declines the full series.

Cancelled and transparent events do not block the resource. Tentative events
block it. An all-day event blocks it for the full day in UTC.

## Access

- Users see and book only the resources of their organization (see
  [organizations.md](organizations.md)).
- These users can read the calendar of a resource. Private events are hidden,
  and confidential events show only as busy (`SharedCalendarPrivacyPlugin`).
- No user owns the calendar of a resource, so no user can edit or share it.

## Limits

- The event of the organizer does not get the `PARTSTAT` of the resource, so the
  event form does not show if the resource accepted or declined.
- If an accepted event moves to a busy time, the resource declines the change.
  The old time stays in the calendar of the resource.
- When a resource accepts a booking, `HttpCallbackIMipPlugin` also asks Django
  to send an invitation email to the address of the resource.
- A resource cannot have a new name, a location, a capacity, opening hours,
  managers that approve bookings, or more than one booking at the same time.
