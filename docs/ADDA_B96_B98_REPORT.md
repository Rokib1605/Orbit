# B96–B98 deployment / security (2026-12-29)

Union 515 (B95 508 + secret-file, backup-manifest, rollback
runbook, 3 tests, this report). Flags OFF, 0/56
production-promoted, production 48. No `apps/mobile`, no push,
no deploy, no host networking, no TLS bypass. No Docker/Podman
or Caddy binary in this VM: image/compose/proxy are statically
pinned templates, not verified runs.

B96 Docker/compose: both Dockerfiles multi-stage, non-root,
root-owned runtime, enrollment-lab removed post-copy,
STOPSIGNAL SIGTERM, bind-aware Node healthcheck. Compose:
read_only+tmpfs, cap_drop ALL (db re-adds entrypoint caps
only), no-new-privileges, init, cpus/mem/memswap/pids/nofile
limits, log rotation 10m×3, stop grace, healthchecks, db on
internal-only network (172.28.0.2, no egress), app internal +
edge (172.28.1.10), loopback-only published ports, app profile
kept, required `${VAR:?}` secrets, no baked values. Bridge
bind resolved in code, opt-in only: `ADDA_BIND_HOST` exact
private literal requires deployed mode +
`ADDA_BIND_PRIVATE_ACK=1` + loopback/private-only
`ADDA_TRUSTED_PROXIES`; wildcard/public/link-local/CGNAT/
hostname/non-canonical refused unconditionally; lab refuses
private; Host authority must equal bind address. App profile
still blocked precisely: bridge DB is non-loopback so config
requires `sslmode=verify-full` and no DB TLS certs/CA are
provisioned — unblock is owner DB TLS + real Docker run.
Base-image digest pinning not done (unverifiable offline, none
invented); mutable tags are a recorded residual.

B97 TLS/proxy/secrets/migration/shutdown: `*_FILE` secret
sources (`OIDC_CLIENT_SECRET_FILE`, `DATABASE_URL_FILE`,
`DATABASE_PASSWORD_FILE`) fail-closed exact-shape (both-set,
relative, non-regular, world-writable, oversize, controls all
refused; errors name variables only; resolved values pass all
existing validation; never serialized). Migration ledger
checksums (sha256 of file bytes) recorded + re-verified under
advisory lock; drift/gap/malformed refused before applying;
legacy NULL rows TOFU-backfilled. Caddy template: TLS 1.2–1.3,
h1/h2, 64KiB cap aligned to backend, XFF replace-not-append,
forwarded-identity stripping, transport timeouts, HSTS
includeSubDomains (no preload), DENY/no-referrer/no-store.
DB TLS pinned verify-full only; private-CA route documented
(system store / NODE_EXTRA_CA_CERTS, never downgrade).
Healthz/readyz exact bodies, no leak; drain tested.

B98 backup/rollback/audit: `scripts/backup-manifest.mjs`
(manifest sha256/counts/schema, retention planner dry-run
only — `--execute` refused, never last verified/younger-than-
RPO, restore checklist incl. schema-not-ahead-of-code,
offline lockfile audit, secrets scan). Rollback runbook
`docs/ADDA_ROLLBACK_RUNBOOK.md` (flag-off → previous image →
compensating migration → fresh-DB dump restore + cutover).
`npm audit` 403 policy_denied — advisory status unverified.
Offline lockfile: exact pins, registry-only, sha512, no
install scripts. Secrets scan 0 unallowlisted findings.

Tests on merged union (borrowed node_modules symlinks, removed
after): targeted b96+b97+b98 39/39; staging validator 61/61;
adjacent config/http-lifecycle/backup-drill-guard/b33-b/b55-c
26/26; deployment-layout 6/6 incl. isolated npm ci. Full
suite not run. One merge conflict (validator cargo-audit pin)
resolved to the stricter form; config/http/server 3-way merges
clean, both slices' markers verified present.

Blockers/next: Docker host verification (build/compose/
read-only postgres/internal network), DB TLS certs/CA, base
digest pinning, `caddy validate` on staging host, real
`npm audit`, real-PostgreSQL restore evidence, backup
scheduling/storage/encryption-at-rest decision, staging host/
domain/signing/phones (owner gates unchanged).
