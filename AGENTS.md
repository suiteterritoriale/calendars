# AGENTS.md

Guidance for coding agents working in this repository.

La Suite Calendars has three parts, and an end-to-end test suite:

- `src/backend/`: Django REST API and CalDAV proxy, with a Dramatiq worker
- `src/frontend/`: one Vite + React app (npm, not pnpm or yarn)
- `src/caldav/`: SabreDAV server (PHP). It stores calendars, events and shares
- `src/e2e/`: Playwright tests

Events do not go through the REST API. The frontend reads and writes them with
CalDAV (`src/frontend/src/features/calendar/services/dav/`), through the Django
proxy. The exception is the ICS import: the frontend sends the file to the REST
API, and a worker task imports it.

## Rules

- **Never query the SabreDAV tables from Django**, even if the two share a
  database. Use the HTTP API of the CalDAV server: CalDAV requests, or
  `/internal-api/` (`src/caldav/src/InternalApiPlugin.php`).
- Django has no model for calendars, events and shares. Do not add one.
- **`make down` deletes the local database.** Use `make stop` to stop the
  services.

## Commands

The commands run in Docker, except Playwright in `make test-e2e`: it runs on the
host and needs `npm install` in `src/e2e/`. `make help` lists them all, and
`README.md` has the setup and the test users. Do not run `npm` or `npx` on the
host for `src/frontend/`. A new worktree needs `make create-env-files` first.

```bash
make start                                # all services, http://localhost:8930
make test-back -- path/to/test.py::TestClass::test_method   # from src/backend/
make lint-back                            # ruff format, ruff --fix, pylint
make test-front -- path/to/file.test.ts   # from src/frontend/
make lint-front                           # oxfmt, tsc, oxlint
bin/front npm run ts:check                # any other frontend command
make test-e2e -- --project chromium       # stops the running services first
```

`compose.yaml` has the ports of the other services. Mailcatcher shows the emails
on http://localhost:8937.

## Before you finish

- Run the linter of each part that you changed. It also formats the files, and
  `make lint-front` includes the type check.
- Run the tests of what you changed, not all of them. CI runs all the backend and
  frontend tests, but not the end-to-end tests.
- If you added a text, add it in `en`, `fr` and `nl` in
  `src/frontend/src/features/i18n/translations.json`. The backend uses the same
  file for the emails.
- If you changed a behavior that `docs/` describes, update the page.

## Conventions

Backend:

- Keep views thin. Put the logic in `core/services/` or in the models.
- Type new functions and changed signatures (arguments and return value). Do not
  type untouched code only for the types.

Frontend:

- Group code by feature in `src/features/`.
- Use React Query for server state where possible.
- Use the components of `@gouvfr-lasuite/ui-components`.
- Keep components in small, separate files. Group helper functions by topic, not
  one per file.
- Do not edit `src/routes.gen.ts`. It is generated from `src/routes/`.

Commits:

- Title: a gitmoji, the area in parentheses, then the title, for example
  `🐛(front) keep a manual scroll`. The areas are `front`, `back`, `caldav`,
  `docs` and `global`.
- Always add a description. Keep lines under 80 characters.
- Do not edit `CHANGELOG.md`. The maintainers update it for each release.

## Documentation

Read the page of a topic before you change it:

- `docs/architecture.md`: how the parts work together, authentication
- `docs/invitations.md`: invitation emails, replies, hidden guest lists
- `docs/recurrence.md`: recurring events
- `docs/freebusy.md`, `docs/hidden-calendars.md`: what a share shows
- `docs/mailboxes.md`: shared mailboxes from La Suite Messages
- `docs/contacts.md`: guest suggestions from La Suite Contacts
- `docs/organizations.md`, `docs/entitlements.md`: who can see and do what
- `docs/resources.md`: rooms and equipment
- `docs/channels.md`: tokens for integrations and CalDAV clients
