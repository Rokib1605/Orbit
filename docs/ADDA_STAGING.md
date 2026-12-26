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
`OIDC_ISSUER=https://…`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`,
`OIDC_REDIRECT_URI=https://…`.
`ADDA_FLAGS=a05:on` is rejected outside lab (CP02 gate). Secrets are
validated for presence only, never logged. Localhost DB requires
explicit `ADDA_ALLOW_LOCAL_DB=1` (disposable local staging only).

## Local disposable staging

```sh
export ADDA_DB_PASSWORD="$(openssl rand -hex 16)"   # disposable only
docker compose -f docs/staging/docker-compose.yml up -d
export ADDA_MODE=staging ADDA_ALLOW_LOCAL_DB=1
export DATABASE_URL="postgres://adda:$ADDA_DB_PASSWORD@127.0.0.1:54329/adda_staging"
# Synthetic configuration for the validator only, no provider connection
export OIDC_ISSUER=https://id.example.invalid OIDC_CLIENT_ID=fixture
export OIDC_CLIENT_SECRET="$(openssl rand -hex 24)"
export OIDC_REDIRECT_URI=https://client.example.invalid/callback
node scripts/staging-smoke.mjs   # local migrations and schema readiness only
docker compose -f docs/staging/docker-compose.yml down  # keep data; destroy a disposable volume explicitly only if intended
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
real-PostgreSQL evidence is available in CI and the independent local synthetic load report, not on the target host. Storage growth is dominated
by events (≤16 KiB envelope each) and attachment metadata;
500 registered users is a planning target, not a measured claim.

## Staging entrypoint and image (MB21)

`services/network/server.mjs` is the fail-closed staging
entrypoint: deployed modes require full validated config, bind
loopback only behind the Caddy TLS template, refuse lab mode
unless `ADDA_ALLOW_LAB_SERVER=1`, check readiness before
listening, run the worker tick, and shut down cleanly on
SIGTERM/SIGINT. `GET /healthz` is liveness; `GET /readyz`
reports migration readiness. Migrations run only with explicit
`ADDA_MIGRATE=1`. Image (build from repository root):
```sh
docker build -f services/network/Dockerfile -t adda-network .
```
The production dependency lock explicitly pins pg, jose, and openid-client.
The image includes the network runtime and isolated identity provider
utilities, not the legacy browser/SQLite server or synthetic enrollment
fixture. The Dockerfile-specific context allowlist excludes credentials
and unrelated files. Node is non-root. Docker was not available on the
review machine, so the actual image build and Compose run must still be
verified.

The optional `app` profile uses **Linux host networking** intentionally:
both the application and the published disposable PostgreSQL port remain
on loopback (127.0.0.1:4184 and 127.0.0.1:54329 respectively).
A bridge-container app bound to its own loopback cannot be reached via
ordinary published ports, and the previous db bridge hostname also failed
deployed DB validation. No non-loopback application bind or TLS bypass
is needed. PostgreSQL 17 uses a distinct disposable volume name; never
attach an existing PostgreSQL 16 data directory to 17 or delete it to
resolve an upgrade.

After the local staging DB migration/readiness smoke above:
```sh
docker compose -f docs/staging/docker-compose.yml --profile app up -d app
curl --fail http://127.0.0.1:4184/readyz
```
Use explicit `ADDA_MIGRATE=1` only for a controlled disposable migration.
The TLS proxy template sets the upstream Host to the exact loopback
authority required by the HTTP adapter. Real domain/TLS/IdP configuration,
verified container execution and owner approval remain separate gates. The target production host remains unmeasured; the independent local real PostgreSQL load results are synthetic loopback evidence, not hosting certification. Rollback: redeploy
previous image/commit; migrations are additive; restore the
pre-deploy dump into a fresh database and cut over.
