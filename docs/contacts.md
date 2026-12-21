# La Suite Contacts

Calendars can use [Contacts](https://github.com/suiteterritoriale/contacts),
the address book of La Suite, to suggest the attendees of an event. This is
optional. The attendee field always suggests the users of the organization,
from 3 characters.

With Contacts:

- The attendee field also suggests the people, organizations and groups of
  the address book of the user, from the first character, most invited
  first. They come before the users of the organization. When a user is in
  the address book too, the field shows the name of the address book.
- A name from the address book stays with the user. The invitation gives an
  attendee the name of their account, or no name.
- A group shows as one row. A pick adds each member that has an address. A
  group of more than 1000 members is refused.
- When Contacts is unavailable, the field suggests only the users of the
  organization. After 5 failures in 30 seconds, Calendars stops calling
  Contacts for `CONTACTS_UNAVAILABLE_COOLDOWN` seconds.
- After Calendars sends the first invitation to an attendee, it reports
  the attendee to Contacts, so that Contacts ranks the attendee higher.
  Calendars reports on behalf of the user who made the change, also when
  the invitation comes from a mailbox or a shared calendar. If no user
  comes with the change, Calendars does not report it. The pick of a group is
  reported too. A report that fails never stops an invitation, and is not
  retried.

The browser never calls Contacts. All calls go through the backend.

## Settings

| Setting | Default | Description |
|---|---|---|
| `CONTACTS_BASE_URL` | None | Base URL of Contacts. The integration is off while unset. Calendars calls Contacts as the user, with the access token of their session: needs `OIDC_STORE_ACCESS_TOKEN`. |
| `CONTACTS_CHANNEL_ID` | None | Id of the Contacts channel (scope `interactions:write`). Calendars sends the reports with it. Without a channel, nothing is reported. |
| `CONTACTS_CHANNEL_API_KEY` | None | API key of the Contacts channel. Supports `_FILE`. |
| `CONTACTS_TIMEOUT` | `2.0` | Timeout in seconds of a call to Contacts. The attendee field waits for it while the user types. |
| `CONTACTS_UNAVAILABLE_COOLDOWN` | `30` | Seconds during which Calendars no longer calls Contacts once it keeps failing. |
| `API_CONTACTS_GROUP_MEMBERS_THROTTLE_RATE` | `30/hour` | How often a user can add a group. |

Example:

```shell
CONTACTS_BASE_URL=https://contacts.example.org
OIDC_STORE_ACCESS_TOKEN=True
OIDC_STORE_REFRESH_TOKEN=True
OIDC_STORE_REFRESH_TOKEN_KEY=<key from bin/fernetkey>
CONTACTS_CHANNEL_ID=<channel id>
CONTACTS_CHANNEL_API_KEY=<channel key>

# The field searches from the first character.
API_USERS_LIST_THROTTLE_RATE_BURST=120/minute
API_USERS_LIST_THROTTLE_RATE_SUSTAINED=1200/hour
```

The access token of the session can expire before the session does. When
Contacts refuses it, Calendars refreshes it once and calls again. The refresh
token stops with the session of the user at the identity provider. Set the
idle time of this session as long as a session of Calendars, or the field
suggests only the users of the organization.

A refresh keeps the ID token in the session, so that logout at the identity
provider still works.

django-lasuite 1.2.1 fails to refresh the token when the identity provider
keeps the refresh token and sends only a new access token
([django-lasuite#132](https://github.com/suitenumerique/django-lasuite/issues/132)).
Until a fixed release, Calendars catches this failure: the field suggests
only the users of the organization, and a group answers that its members
are not available.

The reports go in the `contacts` queue of the worker. To keep a slow Contacts
from holding the invitation emails, run a worker for this queue only
(`python worker.py --queues=contacts`) and exclude it from the others.

## Configure Contacts and the identity provider

- Calendars and Contacts use the same identity provider.
- Add the OIDC client id of Calendars to the
  `OIDC_RS_ALLOWED_AUDIENCES` of Contacts.
- Keep `event_invite` in the `channel_kinds` of the `interactions` of the
  `EXTERNAL_API` setting of Contacts. Contacts accepts the reports of a
  channel only for these kinds. It is there by default.
- Create the channel in Contacts:

  ```shell
  python manage.py create_channel --name "Calendars interactions" \
    --scope-level global --scopes interactions:write
  ```

## Local development

Log in to Calendars through the Keycloak of Contacts (realm `contacts`),
which has the same test users:

1. In this realm, create a confidential client `calendars` with the
   redirect URI `http://localhost:8931/*` and an audience mapper for
   `contacts`.
2. In `env.d/development/backend.local`, point the `OIDC_OP_*` endpoints to
   `http://localhost:8975/realms/contacts/protocol/openid-connect/` (use
   `host.docker.internal` for the JWKS, token and userinfo endpoints). Set
   `OIDC_RP_CLIENT_ID=calendars` and its secret.
3. Add the settings above, with
   `CONTACTS_BASE_URL=http://host.docker.internal:8971`, and configure
   Contacts as above.

Log in as `user1` / `user1`. `make demo` in Contacts gives this user
contacts and groups.
