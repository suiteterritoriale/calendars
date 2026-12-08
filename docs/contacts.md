# La Suite Contacts

Calendars can use La Suite Contacts to suggest the attendees of an event.
This is optional. By default, the attendee field suggests the users of the
organization. The contact search of django-lasuite
(`lasuite.contact_search`) selects the source of the suggestions.

| Backend | Suggests | Shortest query |
|---|---|---|
| `core.contact_search.LocalContactSearchBackend` (default) | The active users of the organization of the user | 3 characters |
| `core.contact_search.ContactsBackend` | The contacts and groups of the user in [La Suite Contacts](https://github.com/suitenumerique/contacts), most invited first | 1 character |

With the Contacts backend:

- A group shows as one row. A pick adds each member that has an address.
- If Contacts cannot answer, the fallback backend answers. By default, this
  is the local backend.
- After Calendars sends a first invitation, it reports the attendee to
  Contacts. Thus the people that the user invites most come first. A report
  that fails never stops an invitation. The reports go in the `contacts`
  queue. When Contacts does not answer, the reports stop for 5 minutes, so
  they do not hold the workers. For full isolation, run a worker for this
  queue only (`python worker.py --queues=contacts`) and exclude it from the
  others.

## Configure Calendars

```shell
LASUITE_CONTACT_SEARCH_BACKEND=core.contact_search.ContactsBackend
LASUITE_CONTACT_SEARCH_PARAMETERS={"base_url": "https://contacts.example.org"}

# The search uses the access token of the user.
OIDC_STORE_ACCESS_TOKEN=True
OIDC_STORE_REFRESH_TOKEN=True
OIDC_STORE_REFRESH_TOKEN_KEY=<key from bin/fernetkey>
OIDC_RENEW_ID_TOKEN_EXPIRY_SECONDS=240

# Optional. Without it, Calendars does not report the invitations.
CONTACTS_CHANNEL_ID=<channel id>
CONTACTS_CHANNEL_API_KEY=<channel key>

# The field searches from the first character.
API_USERS_LIST_THROTTLE_RATE_BURST=120/minute
API_USERS_LIST_THROTTLE_RATE_SUSTAINED=1200/hour
```

`LASUITE_CONTACT_SEARCH_PARAMETERS` is a Python dict literal. For its other
keys, see the
[django-lasuite guide](https://github.com/suitenumerique/django-lasuite/blob/main/documentation/how-to-use-contact-search-backend.md).

Two token limits make the fallback answer without a message to the user:

- `OIDC_RENEW_ID_TOKEN_EXPIRY_SECONDS` must be less than the lifetime of an
  access token. Keycloak gives 300 seconds by default.
- Calendars refreshes the token only at a search. Set the idle time of the
  session at the identity provider as long as a session of Calendars.
  Keycloak gives 30 minutes by default.

## Configure Contacts and the identity provider

- Calendars and Contacts use the same identity provider.
- In Contacts, add the OIDC client id of Calendars to
  `OIDC_RS_ALLOWED_AUDIENCES`. If this id is not `calendars`, also add it to
  the `kinds` of `EXTERNAL_API`.
- In the identity provider, add `contacts` to the audience of the tokens of
  Calendars. In Keycloak, use an audience mapper on the Calendars client.
- Create the service channel in Contacts:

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
   `{"base_url": "http://host.docker.internal:8971"}`, and configure
   Contacts as above.

Log in as `user1` / `user1`. `make demo` in Contacts gives this user
contacts and groups.
