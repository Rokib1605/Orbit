# Adda rollback / backup / restore runbook (B98-C)

Status: operator tooling and procedure only. **No public deployment,
no real user data, flags OFF, 0/56 production-promoted, production
48/100.** Nothing here authorizes a deploy, a purchase, or pointing
any tool at a real database. The disposable loopback drill
(`scripts/backup-drill.mjs`) refuses non-loopback hosts; the
manifest/retention/checklist tooling (`scripts/backup-manifest.mjs`)
never deletes, restores, or deploys anything.

## Artefacts to record for every deploy candidate

Record these together, before cutover; a rollback is only as good
as this record:

- Git commit (full hex) and, if an image was built, its digest
  (`sha256:<hex>`), never a mutable tag alone.
- Schema version the candidate expects (`database.mjs`
  `schemaVersion` = migration file count; 86 at B98-C).
- Pre-deploy dump (`pg_dump -Fc`, custom format) plus its manifest:

```sh
node scripts/backup-manifest.mjs manifest \
  --file pre-deploy.dump --id adda-YYYY-MM-DD-<commit7> \
  --schema-version 86 \
  --counts orbit_migrations=86,orbit_accounts=N,orbit_devices=N,orbit_sessions=N,orbit_events=N \
  --commit <full-commit-hex>
```

  Add `--verified` only after the dump has actually been restored
  somewhere disposable and counts matched (drill or checklist
  below). The manifest carries sha256, byte size, schema version
  and core-table counts, and refuses secret-bearing fields, so it
  is safe to paste into an incident thread. The dump itself is
  not: treat it as production data, encrypt at rest, never commit
  it, never paste connection strings next to it.
- Flag state (`ADDA_FLAGS` value; production snapshot must be
  all-off until promotion gates pass).

## Decision tree

1. **Bad behaviour, schema unchanged, no data corruption?**
   First flip flags off (`ADDA_FLAGS=<feature>:off`, or empty in
   production where everything is already off). No deploy needed.
   If the defect is in always-on code, redeploy the previous
   commit/image digest. Done; do not touch the database.
2. **Candidate applied new migrations?** Migrations are additive
   only: never edit or delete an applied migration, never migrate
   down. Old code may run against the newer schema only if the
   added tables/columns are inert for it — when in doubt, assume
   not: the restore checklist fails `schema-not-ahead-of-code`
   for exactly this case. Prefer a compensating migration in a
   fix-forward release over a data restore.
3. **Data corrupted or wrong-schema writes already happened?**
   Restore path below. This loses writes after the dump; that
   trade-off is an owner decision, recorded with the RPO actually
   achieved (dump time), not the RPO hoped for.
4. **Unsure which case?** Stop writes first (flag off / stop the
   app), take a fresh dump of the suspect database for forensics,
   then decide. Never restore over the only copy of anything.

## Restore + cutover (case 3)

1. Restore the pre-deploy dump into a **fresh** database; never
   restore in place over the live one.
2. Verify before cutover with `restoreVerificationChecklist`
   (`scripts/backup-manifest.mjs`): manifest valid, archive sha256
   matches, restored schema version equals the manifest and is not
   ahead of the code about to run, core-table counts match the
   manifest exactly, readiness reports `ready` with
   `migrations == schemaVersion`. Any failure = do not cut over;
   investigate on the fresh database, live traffic untouched.
3. Point `DATABASE_URL` at the restored database (secret via the
   deployment secret store, never in a file or chat), start the
   previous commit/image, check `/healthz` then `/readyz`.
4. Keep the suspect database read-only for forensics until the
   owner signs off on dropping it. Record: dump id, manifest,
   checklist output, commit/image rolled back to, writes lost
   (time window), who decided.

Rehearse the mechanics only on disposable loopback data:
`ADDA_BACKUP_DRILL_ACK=disposable-loopback node scripts/backup-drill.mjs`
(guards refuse anything else), and
`test/backup-restore.test.mjs` in CI against real PostgreSQL.
Embedded-PGlite results do not prove PostgreSQL restore.

## Retention / rotation

`planBackupRetention` is a dry-run planner with no execute path
(`--execute` is refused). Invariants: with no verified backup it
deletes nothing; the newest verified backup is never a candidate;
nothing younger than the RPO window (default 24 h) is a candidate;
the newest `keepVerified` (default 3) verified backups are kept;
only backups older than `maxAgeMs` (default 30 d) beyond those
protections are listed as `deleteCandidates`; future-dated
backups are kept and flagged as clock skew. An operator reviews
the plan and deletes candidates through the storage provider's
own tooling, then re-runs the planner to confirm a verified
restore point still remains. Row-level retention inside the
database is separate: `services/network/cleanup.mjs` (worker
tick, bounded batches, never deletes events/membership/accounts/
devices; MLS pruning is flag-off and dry-run by default).

## Security audit notes (B98-C)

- Dependency advisories are **unverified**: `npm audit` in this
  environment returns `403 policy_denied` from the registry
  policy, so no advisory claim is made. Offline shape audit
  (`node scripts/backup-manifest.mjs audit-lockfile`) passes:
  3 direct prod + 1 dev dependency, all exact-pinned; 18 locked
  packages (17 prod incl. 1 optional, 1 dev-only), all resolved
  from `registry.npmjs.org` with sha512 integrity, no install
  scripts, licences MIT×15 / ISC×2 / Apache-2.0×1. Re-run a real
  `npm audit` wherever registry policy allows before any release.
- Secrets scan (`node scripts/backup-manifest.mjs scan-secrets .`):
  high-confidence shapes (private keys, cloud/GitHub/Slack token
  shapes) anywhere, credentialed connection URLs outside the test
  tree. At B98-C: 510 files, 0 findings, 9 allowlisted synthetic
  loopback template URLs (listed with reasons in
  `SECRET_SCAN_ALLOWLIST`), 230 synthetic fixture URLs in tests
  counted and skipped. Findings never echo the matched secret.
  Any new credentialed URL outside tests fails the suite until
  allowlisted with a reason.
- `docs/SECURITY_AUDIT.md` is the 2026-12-21 static review; many
  findings (rate limits, join floor, read receipts, exact-key
  validation) have since been addressed in later batches, so do
  not read it as the current state. Current spot checks in
  `test/b98-c-deploy.test.mjs`: log redaction scrubs credentialed
  URLs and password fields, production flag snapshot is all-off
  even when `ADDA_FLAGS` asks for on.
- Logs: structured allow-list fields only (`logLine`), defence in
  depth via `log-redaction.mjs`; never log dump contents, counts
  are fine, connection strings and tokens are not.

## Comms template (incident thread)

```
Rollback: <flag-off | previous commit/image | dump restore>
Reason: <one line, no secrets, no user content>
From: commit <hex> image sha256:<hex> schema v<N>
To:   commit <hex> image sha256:<hex> schema v<N>
Dump: <manifest id, createdAt, verified yes/no> (restore case only)
Writes lost: <none | window after dump time>
Checklist: <pass | failures>  Readiness: <ready/not>
Next: <fix-forward owner + what evidence is needed>
```

## Abort criteria

Stop and escalate to the owner instead of improvising when: no
verified dump exists; the checklist fails; restored schema is
ahead of every available code version; the only copy of suspect
data would be overwritten; or the fix would require a purchase,
a public deployment, provider credentials, a signing key, or
real-user data access. Those remain owner-only gates.
