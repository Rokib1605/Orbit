# Adda staging readiness (MB06)

Disposable staging only. **No public deployment, no real user data, no
hosting purchase.** Capacity target for later production planning is 500
registered users; that figure is **not** measured or claimed here.
Synthetic load results must be reported with CPU/RAM/latency/throughput/
DB connections/errors from the actual run (see `scripts/load-soak.mjs`
and `docs/LOAD_PLAN.md`); embedded-PGlite numbers are smoke evidence,
not capacity proof.

## Configuration (fail-closed, `services/network/config.mjs`)

`loadConfig(env)` rejects configuration outside lab mode unless set:
`ADDA_MODE=staging|production`, `DATABASE_URL=postgres://…`,
`OIDC_ISSUER=https://…`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`.
`ADDA_FLAGS=a05:on` is rejected outside lab (CP02 gate). Secrets are
validated for presence only, never logged. Localhost DB requires
explicit `ADDA_ALLOW_LOCAL_DB=1` (disposable local staging only).

## Local disposable staging

```sh
export ADDA_DB_PASSWORD="$(openssl rand -hex 16)"   # disposable only
export OIDC_CLIENT_SECRET="$(openssl rand -hex 32)"
export OIDC_REDIRECT_URI=https://client.example.invalid/callback
docker compose -f docs/staging/docker-compose.yml up -d --wait db
export ADDA_MODE=staging ADDA_ALLOW_LOCAL_DB=1 ADDA_SYNTHETIC_DATA=1 PORT=4184
export DATABASE_URL="postgres://adda:$ADDA_DB_PASSWORD@127.0.0.1:54329/adda_staging"
# Synthetic configuration for the validator only, no provider connection
export OIDC_ISSUER=https://id.example.invalid OIDC_CLIENT_ID=fixture
node scripts/staging-smoke.mjs   # local migrations and schema readiness only
# Optional local HTTP check after the smoke test succeeds
node services/network/server.mjs &
app_pid=$!
curl --retry 5 --retry-connrefused --fail http://127.0.0.1:4184/healthz
curl --fail http://127.0.0.1:4184/readyz
kill -TERM "$app_pid"
wait "$app_pid"
docker compose -f docs/staging/docker-compose.yml down  # preserve data
```

Docker was not available on the authoring machine, so this compose file
is a reviewed template, **not** a verified run. Migrations are the
numbered SQL files in `services/network/migrations/` applied by
`migrate()` under an advisory lock; each applies atomically.

## Health, readiness, logging, limits

- Liveness: `GET /healthz` (process only).
- Readiness: `readiness(database)` — DB reachable and all migrations 1 through the current schema version, without gaps.
- Logs: `logLine()` structured JSON with an allow-list of fields
  (op/code/status/ms/count/epoch); message text, tokens and envelopes
  are dropped by construction.
- Existing limits: 64 KB request bodies, per-op RPC rate limits,
  10 s statement timeout, pool max 8, header/request timeouts.
  Reverse-proxy template caps bodies and sets HSTS/nosniff/no-store
  (`docs/staging/Caddyfile.template`).

## Backup / restore rehearsal (disposable)

```sh
pg_dump "$DATABASE_URL" -Fc -f staging-backup.dump
createdb adda_restore && pg_restore -d adda_restore staging-backup.dump
# verify: migration version, row counts on synthetic fixture, readiness
```

`test/backup-restore.test.mjs` covers this against real PostgreSQL when
`ORBIT_TEST_DATABASE_URL` is set; it is skipped on embedded PGlite and
must run in CI/staging before any real accounts.

## Rollback

- Code: redeploy previous commit; migrations are additive — never edit
  an applied migration, add a compensating one.
- Data: restore the pre-deploy dump into a fresh database, point
  `DATABASE_URL` at it, verify readiness, then cut over.
- Flags: `ADDA_FLAGS=b01:off,…` disables prototype features without a
  deploy; `a05` stays off until CP02 passes.

## Monitoring (minimum before real users)

RPC metrics counters (`handler.metrics()`, bounded cardinality), worker
tick results (`exhausted/swept/scheduled/remindersSent`), readiness
probe, DB connection count, error-rate alert on `internal_error`.
No content-bearing telemetry.

## Database reliability (MB15)

Migrations are numbered SQL files applied atomically under an
advisory lock in order; never edit an applied migration, add a
compensating one. Required env: `DATABASE_URL` (deployed modes),
pool bounded by `poolMax` (1–32, default 8), 10 s statement
timeout, 5 s connection timeout. Retention cleanup
(`services/network/cleanup.mjs`, run by the worker tick) deletes
only expired/long-ended operational rows in bounded batches:
ended sessions + refresh rows after 30 days, expired invites,
expired/consumed key packages, expired/claimed welcomes, push
tokens unused for 90 days, expired attachments marked `expired`.
Message events, membership, accounts and devices are never
deleted by cleanup. Backup: `pg_dump -Fc`; restore into a fresh
database, verify migration version + readiness, then cut over
(drill in `test/backup-restore.test.mjs`, real PostgreSQL only).
Embedded PGlite tests do not prove PostgreSQL compatibility;
real-PostgreSQL evidence is CI-only. Storage growth is dominated
by events (≤16 KiB envelope each) and attachment metadata;
500 registered users is a planning target, not a measured claim.

## Staging entrypoint and image (MB21)

`services/network/server.mjs` is the fail-closed staging
entrypoint: deployed modes require full validated config, bind
loopback by default behind the Caddy TLS template (B96-A
private-bridge opt-in below), refuse lab mode
unless `ADDA_ALLOW_LAB_SERVER=1`, check readiness before
listening, run the worker tick, and shut down cleanly on
SIGTERM/SIGINT. `GET /healthz` is liveness; `GET /readyz`
reports migration readiness. Migrations run only with explicit
`ADDA_MIGRATE=1`. Image (B75-B/B76): `docker build -t adda-network .`
from the repository root (root `Dockerfile`), or equivalently
`docker build -f services/network/Dockerfile -t adda-network .`
(foundation REV14 isolated runtime, kept and harmonized in B76;
both are root-context, Node 24 Alpine, non-root, healthcheck, no
baked secrets, and copy the same five production identity files).
The isolated runtime installs only the pinned production
dependencies from `services/network/package-lock.json` (incl.
`openid-client`, which `services/identity/provider.mjs` imports)
and copies the network modules/migrations plus the five production
identity helpers (provider, provider-support re-export shim,
discovery/fetch guards, shared errors); the SQLite store, synthetic
fixture, identity/alpha/enrollment labs and tests are excluded by
`.dockerignore` / `Dockerfile.dockerignore`, lab mode is refused at
startup under `NODE_ENV=production`, and a missing ceremony
module/package refuses startup (`oidc_ceremony_unavailable`)
instead of failing per-request. Use Compose for the database only
and run Node on the host as shown above. The optional app profile
remains unverified and blocked (B96-A status below). Do not
enable host networking or disable database TLS to work around
these checks. Docker was not available on the authoring
machine, so the image/compose are reviewed templates, not a
verified run. A modest VPS (2 vCPU / 2–4 GB) is plausible for
500 registered users, but that is an unmeasured estimate until
MB20 staging runs on real PostgreSQL exist. Rollback: redeploy
previous image/commit; migrations are additive; restore the
pre-deploy dump into a fresh database and cut over.

## Docker/Compose hardening and bridge bind (B96-A)

Compose (`docs/staging/docker-compose.yml`) now sets, for both
services: `read_only` root filesystem with `tmpfs` scratch
(`/tmp`, plus `/var/run/postgresql` for db), `cap_drop: ALL`
(db re-adds only `CHOWN/DAC_OVERRIDE/FOWNER/SETGID/SETUID` for
its root entrypoint phase before it drops to `postgres`; app
adds none and runs as `node`), `no-new-privileges`, `init`,
cpu/memory/memory+swap/pids/nofile limits, json-file log
rotation (10 MB × 3), restart `unless-stopped`, stop grace
periods (db 30 s with `SIGINT`; app 35 s, exceeding the
server's 30 s shutdown deadline), and healthchecks (db
`pg_isready`; app bind-aware Node fetch of `/healthz`, same
probe as the image `HEALTHCHECK`). The db sits only on the
`adda-internal` bridge (`internal: true`, no egress, static
172.28.0.2); the app joins it (172.28.0.10) plus `adda-edge`
(static 172.28.1.10, gateway 172.28.1.1) for the
loopback-published port and outbound IdP access. Published
ports remain loopback-only (`127.0.0.1:54329`, `127.0.0.1:4184`).
If 172.28.0.0/23 collides with a host/VPN network, change both
subnets, the static addresses and the bind variables below
together. Secrets are required operator interpolation only —
no baked or defaulted values; supply them via the shell or an
untracked env file (`docker compose --env-file
docs/staging/.env …`, that file `chmod 600`, never committed).
Base images remain on mutable tags (`node:24-alpine`,
`postgres:16-alpine`): Docker/Podman were absent on the
authoring machine, so no digest could be verified offline and
none is invented in the Dockerfiles/compose. Before any real
deployment the owner must pin verified digests
(`docker buildx imagetools inspect node:24-alpine`, likewise
postgres) — the mutable tag is a residual supply-chain risk
until then. Both Dockerfiles are multi-stage, non-root,
`STOPSIGNAL SIGTERM`, and remove the enrollment lab again
after copying modules (defence in depth over `.dockerignore`).

Bridge bind: published-port forwarding targets the container's
bridge interface, never its loopback, so the historic
loopback-only listener was unreachable through the published
port. `ADDA_BIND_HOST` (validated in `config.mjs`, re-checked
in `http.mjs`) is the opt-in: unset/empty or a loopback literal
keeps the historic guarantee; an exact private literal
(RFC1918/ULA) requires **all** of a deployed mode,
`ADDA_BIND_PRIVATE_ACK=1`, and `ADDA_TRUSTED_PROXIES` naming
only loopback/private edge addresses. Wildcard (`0.0.0.0`,
`::`), public, link-local, CGNAT, hostname, zone-id and
non-canonical forms are refused unconditionally, ack or not,
and lab mode refuses any private bind. The compose template
defaults to loopback with empty ack/trusted values; the
operator opt-in for the shipped addressing is exactly
`ADDA_BIND_HOST=172.28.1.10 ADDA_BIND_PRIVATE_ACK=1
ADDA_TRUSTED_PROXIES=172.28.1.1`. Residual exposure: anything
else attached to `adda-edge` could then reach the app directly
(the template attaches only the app; the db cannot, as the app
does not listen on its internal address), and the gateway
source assumption for `X-Forwarded-For` trust is unverified —
if the forwarded source differs, XFF is ignored (shared
bucket), never widened. The `Host` authority must equal the
bind address (`172.28.1.10:4184`), so a host-side check needs
`curl -H 'Host: 172.28.1.10:4184' http://127.0.0.1:4184/healthz`
and a Caddy edge in front of a private bind must set
`header_up Host 172.28.1.10:4184` instead of the loopback
authority in the template.

**The app profile is still blocked, precisely:** the bridge
database address (`db:5432`) is not loopback, so config
requires `sslmode=verify-full`; this template provisions no
PostgreSQL TLS certificates/CA and deliberately sets no
`ADDA_DB_TLS_ACK` bypass, so the app refuses to start against
the compose db even with the bind opt-in. Unblocking needs
owner-provisioned DB TLS (server cert + CA the app verifies),
then a real Docker run verifying: image build, db health
under read-only/cap-drop, published-port reachability with
the bind opt-in, forwarded-source address, and log/resource
limits. Flags remain off; this is staging-template hardening,
not a deployment (0/56, production readiness unchanged).
