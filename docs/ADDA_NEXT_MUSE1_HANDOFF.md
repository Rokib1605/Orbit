# Muse 1 — next takeover after CP03

Use this only after the owner asks you to take over while ChatGPT's limit is
unavailable. Continue the existing task to a checkpoint first; do not restart
it or repeat completed work. Repository: Rokib1605/Orbit (product name Adda).
Read the **latest** branch `codex/alpha1-android-integration`, not a cached
checkout, and read ADDA_DEVELOPMENT_PLAN.md, ORBIT_PROGRESS.md,
ADDA_DEVICE_APPROVAL.md, ADDA_MULTIROOM_API.md and CP02.md. Verify recent CI
evidence and compare the Muse backend branch at its newest SHA; the snapshot
`cc6348554d24b35561ba1caf7b5d1931d80245d4` has been reviewed for integration,
including fixes to its contract. Do not overwrite reviewed changes. Check for
new commits after that snapshot. Coordinate the evolving contract with Muse 2
working on `muse/android-m04-connected`.

Create a distinct branch `muse/adda-next-takeover` from the latest reviewed
integration, preserving main, existing branches, CI and other agents' work.
Push each independent tested checkpoint; never force-push or deploy.

## Priority 1: A05 CP02 security gates

- Inspect the four-context MLS probe, evaluate maintained, independently
  reviewed Android/web-compatible libraries and licensing. Record evidence,
  compatibility, unresolved risks, and library selection requirements.
- Work on a **fail-closed** roster/epoch and key-credential policy plus atomic
  revocation/rekey-queue design and testable backend boundaries. Require a
  verified library commit and authenticated roster before enabling any real
  send. Demonstrate stale-epoch rejection, device removal, add/rejoin, replay,
  crash/retry, pending rekey, and concurrent roster change with synthetic data.
  Never make base64, a mock cipher or fake credentials an encryption claim.
- Prototype protected local storage using actual platform facilities only
  where supported; otherwise specify a concrete integration contract for
  Muse 2. No export of plaintext history or private keys. Preserve existing
  preview and USB lab. Do not add a production crypto dependency without
  license and review evidence. If blocked on a library, stop the real-send
  integration and continue independent tasks below.

## Priority 2: A03 and A06 backend connection

- The signed second-device approval and loopback enrollment lab already exist.
  Extend their clients/contract tests for first sign-in, approval/deny/revoke,
  timeouts, refresh, reconnect and account-isolation. Coordinate with Muse 2
  for verified Android App Links, P-256 Keystore and consent. No real provider
  credentials are available yet; do not invent them. A reviewed lost-device
  recovery flow is independent of normal device approval.
- Validate multi-room inbox and sync_all (new bounds in ADDA_MULTIROOM_API.md)
  with the connected adapter, including real PostgreSQL concurrency in CI.
  Ensure no regressions in receipts/reactions, revision/membership,
  idempotency, multi-device offline catch-up, or blocked direct rooms.

## Priority 3: A07–A09 independent backend work

- Finish provider-neutral encrypted attachment upload lifecycle and push
  delivery contract, including authorization, byte/size limits, quotas,
  cancellation, expiry, deduplication and revocation. Use synthetic objects;
  do not activate real upload or notification delivery before CP02 and owner
  provider choices.
- A08 reminders: current plan/attendee validation, lease fencing,
  notification dedup key, stale plan and cancellation tests. B06 scheduled
  dispatch: keep atomic send/settle, bounded retries and no persistent raw
  credentials; design the reviewed service principal/device policy rather
  than inventing access tokens.
- A09 staging: configuration/secret validation, migration and isolated
  backup/restore + rollback rehearsal, health/readiness/monitoring and load
  runs. Report measured synthetic results without claiming actual 500-user
  capacity. No public hosting, production data, purchases or store release.
- Work independently on unfinished Alpha 2 backend tasks only once their
  prerequisites and shared contracts are satisfied. Leave UI ownership with
  Muse 2; do not duplicate its M04 work.

## Completion evidence for each checkpoint

Exact branch/commit, changed files, local test commands and outputs, GitHub
CI run links, updated API contract, migration/rollback, any failing/skipped
checks, remaining gates, and next priority. Use regression tests with
embedded and real PostgreSQL, Dart contract and browser probes as relevant.
If workflow edit permission is denied, hand off the precise file and reason;
do not weaken CI or assert missing tests passed. All media and messages
remain fictional until real identity, reviewed MLS, secure storage and
owner approval. Leave main and deployment untouched. ChatGPT independently
reviews the branch when its limit resets.
