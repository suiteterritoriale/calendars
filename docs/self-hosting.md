# Self-Hosting Guide

This guide explains how to deploy Calendars in production, focusing on
Calendars-specific configuration and architecture.

## Overview

Calendars is designed to be self-hosted. See [Architecture](./architecture.md)
for component details. A deployment runs these services:

| Service | Image | Role |
|---|---|---|
| Frontend | `ghcr.io/suiteterritoriale/calendars-frontend` | Serves the web app on port `8080` |
| Backend | `ghcr.io/suiteterritoriale/calendars-backend` | Django API and CalDAV proxy on port `8000` |
| Worker | same image as the backend | Sends the invitation emails, imports files, runs the periodic tasks |
| CalDAV server | `ghcr.io/suiteterritoriale/calendars-caldav` | Stores the calendars and events, on port `80`. Internal only |
| PostgreSQL | | Data of the backend and of the CalDAV server |
| Redis | | Sessions, cache and task queue |
| Reverse proxy | | TLS, and routing between the frontend and the backend |

## Prerequisites

- **A domain name** for the app, with a **TLS certificate**
- **An OpenID Connect provider**, such as Keycloak
- **An SMTP server** to send the invitations
- **PostgreSQL and Redis**, in containers or managed

## Deployment Options

### Docker Compose (Recommended for most users)

**Best for**: small to medium deployments on a single server.

The `compose.yaml` of the repository is for development only: it builds
development images and uses known passwords. Start from the files below
instead.

`compose.yaml`:

```yaml
name: calendars-production

services:
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
    depends_on:
      backend:
        condition: service_healthy

  frontend:
    image: ghcr.io/suiteterritoriale/calendars-frontend:main
    restart: unless-stopped

  backend:
    image: ghcr.io/suiteterritoriale/calendars-backend:main
    restart: unless-stopped
    user: "10000:0"
    env_file: backend.env
    depends_on: &backend-depends-on
      postgresql:
        condition: service_healthy
      redis:
        condition: service_healthy

  worker:
    image: ghcr.io/suiteterritoriale/calendars-backend:main
    restart: unless-stopped
    user: "10000:0"
    command: ["python", "worker.py"]
    # Let the running tasks end: the worker waits up to 10 minutes for them.
    stop_grace_period: 11m
    env_file: backend.env
    # The healthcheck of the image probes the web server.
    healthcheck:
      disable: true
    depends_on: *backend-depends-on

  caldav:
    image: ghcr.io/suiteterritoriale/calendars-caldav:main
    restart: unless-stopped
    env_file: caldav.env
    healthcheck:
      test: ["CMD", "curl", "-fsS", "-o", "/dev/null", "http://localhost/caldav/healthz"]
      interval: 10s
      timeout: 5s
    depends_on:
      postgresql:
        condition: service_healthy

  postgresql:
    image: postgres:16-alpine
    restart: unless-stopped
    env_file: postgresql.env
    volumes:
      - ./create-app-database.sh:/docker-entrypoint-initdb.d/create-app-database.sh:ro
      - postgresql-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h localhost -U calendars -d calendars"]
      interval: 5s
      timeout: 5s

  redis:
    image: redis:8-alpine
    restart: unless-stopped
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - redis-data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 5s

volumes:
  caddy-data:
  postgresql-data:
  redis-data:
```

`Caddyfile`. Caddy gets the certificate and sets `X-Forwarded-Proto`:

```caddyfile
calendars.example.org {
	@backend path /api/* /external_api/* /caldav /caldav/* /.well-known/caldav /ical/* /rsvp/* /admin /admin/* /static/* /__heartbeat__/*
	handle @backend {
		reverse_proxy backend:8000
	}
	handle {
		reverse_proxy frontend:8080
	}
}
```

`postgresql.env`. `POSTGRES_PASSWORD` is for the `postgres` superuser, which
the app does not use:

```bash
POSTGRES_PASSWORD=<superuser password>
APP_DB_PASSWORD=<database password>
```

`create-app-database.sh`. PostgreSQL runs it once, when its volume is empty. It
creates the database and its owner, which is not a superuser:

```bash
#!/bin/sh
set -e
psql -v ON_ERROR_STOP=1 -v password="$APP_DB_PASSWORD" -U postgres <<'EOSQL'
CREATE USER calendars PASSWORD :'password';
CREATE DATABASE calendars OWNER calendars;
EOSQL
```

`backend.env`, read by the backend and the worker:

```bash
DJANGO_SETTINGS_MODULE=calendars.settings
DJANGO_CONFIGURATION=Production
DJANGO_SECRET_KEY=<secret key>
SALT_KEY=<salt>
# "backend" is the host name that the CalDAV server calls.
DJANGO_ALLOWED_HOSTS=calendars.example.org,backend
DJANGO_CSRF_TRUSTED_ORIGINS=https://calendars.example.org
APP_URL=https://calendars.example.org

DB_HOST=postgresql
DB_NAME=calendars
DB_USER=calendars
DB_PASSWORD=<database password>

REDIS_URL=redis://redis:6379/0
DRAMATIQ_BROKER_URL=redis://redis:6379/0
DRAMATIQ_RESULT_BACKEND_URL=redis://redis:6379/1

CALDAV_URL=http://caldav:80
CALDAV_INBOUND_API_KEY=<inbound key>
CALDAV_OUTBOUND_API_KEY=<outbound key>
CALDAV_INTERNAL_API_KEY=<internal key>

OIDC_FALLBACK_TO_EMAIL_FOR_IDENTIFICATION=False
OIDC_RP_CLIENT_ID=calendars
OIDC_RP_CLIENT_SECRET=<client secret>
OIDC_OP_JWKS_ENDPOINT=https://auth.example.org/realms/main/protocol/openid-connect/certs
OIDC_OP_AUTHORIZATION_ENDPOINT=https://auth.example.org/realms/main/protocol/openid-connect/auth
OIDC_OP_TOKEN_ENDPOINT=https://auth.example.org/realms/main/protocol/openid-connect/token
OIDC_OP_USER_ENDPOINT=https://auth.example.org/realms/main/protocol/openid-connect/userinfo
OIDC_OP_LOGOUT_ENDPOINT=https://auth.example.org/realms/main/protocol/openid-connect/logout
LOGIN_REDIRECT_URL=https://calendars.example.org
LOGIN_REDIRECT_URL_FAILURE=https://calendars.example.org
LOGOUT_REDIRECT_URL=https://calendars.example.org

EMAIL_HOST=smtp.example.org
EMAIL_PORT=587
EMAIL_USE_TLS=True
EMAIL_HOST_USER=<smtp user>
EMAIL_HOST_PASSWORD=<smtp password>
DEFAULT_FROM_EMAIL=calendars@example.org
```

`caldav.env`. The three API keys have the same values as in `backend.env`:

```bash
PGHOST=postgresql
PGDATABASE=calendars
PGUSER=calendars
PGPASSWORD=<database password>
CALDAV_DB_SCHEMA=sabre
CALDAV_BASE_URI=/caldav/
CALDAV_CALLBACK_BASE_URL=http://backend:8000
CALDAV_INBOUND_API_KEY=<inbound key>
CALDAV_OUTBOUND_API_KEY=<outbound key>
CALDAV_INTERNAL_API_KEY=<internal key>
```

Use a different random value for each secret, for example from
`openssl rand -hex 32`.

Create the two database schemas, then start the services:

```bash
docker compose run --rm backend python manage.py migrate
docker compose run --rm caldav /usr/local/bin/init-database.sh
docker compose up -d
```

The `main` tag moves with each merge. Releases have a version tag: once one
is available for these images, use it, with the same version for the three
images. Do not pin `main` by digest: the CI deletes untagged images.

### Ansible Deployment

**Best for**: multi-server deployments and infrastructure automation.

The [La Suite territoriale Ansible collection](https://github.com/suiteterritoriale/ansible)
deploys the other apps of La Suite with rootless Podman. It has no released
role for Calendars yet.

### Kubernetes Deployment

There is no official Helm chart. The images run on Kubernetes with the same
settings as above. Run the two database commands as a job before each
rollout, and do not expose the CalDAV server outside the cluster.

The backend and the CalDAV server talk over plain HTTP, and their requests
carry the API keys. Limit this traffic with a network policy. On a cluster with
several nodes, encrypt it too, with an encrypted pod network or a service mesh.

## Calendars-Specific Configuration

### 1. Environment Configuration

Environment variables configure all the services. The full list of the
backend is in `src/backend/calendars/settings.py`.

- `DJANGO_SETTINGS_MODULE=calendars.settings` and
  `DJANGO_CONFIGURATION=Production` are required on the backend, the worker
  and each `manage.py` command.
- Secrets such as `DJANGO_SECRET_KEY`, `DB_PASSWORD`,
  `OIDC_RP_CLIENT_SECRET`, `EMAIL_HOST_PASSWORD` and the `CALDAV_*_API_KEY`
  can come from a file: set `<NAME>_FILE` to its path. The CalDAV server
  does not support this.
- `DATABASE_URL` can replace the `DB_*` variables of the backend.

### 2. Reverse Proxy

The proxy sends these paths to the backend, and all the others to the
frontend:

| Path | Purpose |
|---|---|
| `/api/*` | API of the web app, and OIDC login |
| `/external_api/*` | API for the other apps, when it is on |
| `/caldav`, `/caldav/*`, `/.well-known/caldav` | CalDAV clients |
| `/ical/*` | iCal feeds |
| `/rsvp/*` | Answers from the invitation emails |
| `/admin`, `/admin/*`, `/static/*` | Django admin |
| `/__heartbeat__/*` | Health check of the backend and its database |

The proxy must:

- set `X-Forwarded-Proto`, and replace the value that a client sends.
  Without it, the backend redirects to HTTPS in a loop;
- let the WebDAV methods through (`PROPFIND`, `REPORT`, `MKCALENDAR`...);
- keep the `Authorization` header, which CalDAV clients use.

### 3. CalDAV Server

The CalDAV server trusts the user name that the backend sends. Never publish
its port. Clients reach it through the backend, at `/caldav/`.

Three keys protect the calls between the backend and the CalDAV server:

| Variable | Protects |
|---|---|
| `CALDAV_OUTBOUND_API_KEY` | CalDAV requests from the backend |
| `CALDAV_INTERNAL_API_KEY` | Internal API of the CalDAV server (setup, imports, resources) |
| `CALDAV_INBOUND_API_KEY` | Scheduling callbacks to the backend, which send the invitations |

`CALDAV_CALLBACK_BASE_URL` is the internal URL of the backend. Its host must
be in `DJANGO_ALLOWED_HOSTS`.

The backend and the CalDAV server can share a database.
`CALDAV_DB_SCHEMA` puts the CalDAV tables in their own PostgreSQL schema. Do
not change it after the first start: the server would start with an empty
schema.

### 4. Identity Management

Users log in with OpenID Connect (OIDC). The provider must be compliant and
return [trusted email addresses](#trusted-email-addresses). In the provider,
create a confidential client with:

- the redirect URI `https://calendars.example.org/api/v1.0/callback/`
- the post-logout redirect URI
  `https://calendars.example.org/api/v1.0/logout-callback/`
- the scopes `openid email`, and the `email` claim at the userinfo endpoint

The first login creates the user and their organization. By default, the
organization is the domain of the email address: users of the same domain
find each other and see each other's availability. To use a claim instead,
set `OIDC_USERINFO_ORGANIZATION_CLAIM`. See
[Organizations](./organizations.md).

`ORG_DEFAULT_SHARING_LEVEL` sets what the members of an organization see of
each other's calendars: `none`, `freebusy` (default), `read` or `write`.

#### Trusted email addresses

OIDC does not guarantee that an email address is verified or unique, and
Calendars does not check the `email_verified` claim. A user who can choose
their address at the provider could take the identity or the organization of
someone else.

The email address identifies the owner of the calendars. By default, its
domain also gives the organization.
Use a provider that verifies the addresses, gives each one to a single user,
and does not let users change theirs without a new verification.

`OIDC_FALLBACK_TO_EMAIL_FOR_IDENTIFICATION` is `True` by default: a login with
an unknown `sub` opens the existing account that has the same email address.
The example sets it to `False`, so that this login is refused. Keep
`OIDC_ALLOW_DUPLICATE_EMAILS` at `False` too.

#### Changing the identity provider

A `sub` is only unique within one provider, and the app does not store which
provider gave it. If a new provider gives a user the old `sub` of someone else,
this user opens the account of that person. To change the provider:

1. Back up the database, then stop the backend: `docker compose stop backend`
2. Clear the old `sub` values:

   ```bash
   docker compose run --rm backend python manage.py shell -c \
     "from core.models import User; User.objects.update(sub=None)"
   ```

3. In `backend.env`, set the new provider and
   `OIDC_FALLBACK_TO_EMAIL_FOR_IDENTIFICATION=True`, then run
   `docker compose up -d`. The next login of each user finds their account by
   email address, and stores the new `sub`
4. When your users have logged in, set the fallback to `False` again. A user who
   has not logged in by then is refused

### 5. Access and Administrators

With the default entitlements backend, every user who can log in has access
**and is an administrator of their organization**: they can manage its
resources and settings. To restrict this, use another backend. See
[Entitlements](./entitlements.md).

The Django admin, at `/admin/`, has its own accounts:

```bash
docker compose exec backend python manage.py createsuperuser \
  --email admin@example.org --password '<password>'
```

### 6. Invitation Emails

The worker sends an email for each invitation, update, cancellation and
answer. See [Invitations](./invitations.md).

- `APP_URL` is required: the answer links and the images use it.
- `CALENDAR_INVITATION_FROM_EMAIL` sets the sender. The default is
  `DEFAULT_FROM_EMAIL`. Allow your SMTP server to send for this domain (SPF,
  DKIM, DMARC).
- `APP_NAME`, `EMAIL_LOGO_IMG` and `EMAIL_FOOTER_IMG` change the branding.

### 7. Worker

The worker is required: without it, no invitation is sent and no import ends.
It also starts the scheduler of the periodic tasks. You can run several
workers: a Redis lock makes sure that only one schedules.

`WORKER_CONCURRENCY` sets the number of processes (default `4`).
`python worker.py --queues=...` limits a worker to some queues.

### 8. Integration with La Suite

All are optional:

- **Contacts** suggests attendees from the address book of the user. See
  [Contacts](./contacts.md).
- **Messages** gives calendars to shared mailboxes, and sends the invitations
  from them. See [Mailboxes](./mailboxes.md).
- **Meet**: `FRONTEND_MEET_BASE_URL` adds video links to the events.

## Upgrades and Backups

To upgrade, read the [changelog](../CHANGELOG.md), then:

```bash
docker compose pull
docker compose run --rm backend python manage.py migrate
docker compose run --rm caldav /usr/local/bin/init-database.sh
docker compose up -d
```

The last command can take a few minutes when an import runs: the old worker ends
it first.

`init-database.sh` creates the tables on the first run, then applies the
migrations of the CalDAV server. It is safe to run again.

Back up:

- **the PostgreSQL database**, with both schemas:

  ```bash
  (
    tmp=$(mktemp ./calendars.sql.XXXXXX) || exit 1
    trap 'rm -f "$tmp"' EXIT
    docker compose exec -T postgresql pg_dump -U calendars calendars > "$tmp" &&
      mv "$tmp" calendars.sql
  )
  ```

  The file is private to your user, and a failed dump keeps the previous one.
- **the environment files, and the files that the `_FILE` variables name**. Keep
  them private, and apart from the database dumps. Without `DJANGO_SECRET_KEY` and `SALT_KEY`, the
  secrets stored in the database cannot be read.

Redis holds the sessions and the pending tasks. If you lose it, users log in
again, and the emails still in the queue are not sent.

## Security Considerations

- **Email addresses**: only use an identity provider that verifies them. See
  [Trusted email addresses](#trusted-email-addresses).
- **Secrets**: never commit them. Set `SALT_KEY`: its default value is public.
- **CalDAV server, PostgreSQL and Redis**: keep them on a private network.
- **Django admin**: limit `/admin/` to your own network in the proxy.
- **Containers**: the backend image runs as root by default. Set a user of
  group `0`, as in the example.

## Troubleshooting

1. **The backend answers `400 Bad Request`**
   - Add the host name to `DJANGO_ALLOWED_HOSTS`

2. **The browser reports too many redirects**
   - Check that the proxy sets `X-Forwarded-Proto: https`

3. **Login fails**
   - Compare the redirect URI in the provider with the one above
   - Check that the backend can reach the token, userinfo and JWKS endpoints
   - Check that the provider returns the `email` claim

4. **Calendars do not load**
   - Check the logs of the CalDAV server
   - Check that the API keys are the same in `backend.env` and `caldav.env`
   - Check that `init-database.sh` ran

5. **Invitations are not sent**
   - Check that the worker runs, and read its logs
   - Check the logs of the backend for
     `/api/v1.0/caldav-scheduling-callback/`. A `400` means that the host of
     `CALDAV_CALLBACK_BASE_URL` is not in `DJANGO_ALLOWED_HOSTS`. A `401` means
     that `CALDAV_INBOUND_API_KEY` differs
   - Check the SMTP settings

## Next Steps

1. **Test** with a small group of users: login, invitation, CalDAV client
2. **Automate the backups**, and test a restore
3. **Monitor** `/__heartbeat__/`, which checks the backend and its database, and
   `/__lbheartbeat__` on the frontend

For additional help, join the
[Matrix community](https://matrix.to/#/#calendars-official:matrix.org)!
