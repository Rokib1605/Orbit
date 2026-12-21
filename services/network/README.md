# Alpha 1 network delivery foundation

This is an internal database module for the next stage of ORBIT. It is separate from the local SQLite / USB rehearsal. It includes a synthetic loopback HTTP adapter, but has no live identity provider or network Android UI. Internal access and refresh sessions are implemented. It must never be exposed as an API until a server-side principal boundary and the CP02 encryption gate are implemented.

## Run tests

From the root with Node 24:

```sh
npm ci --ignore-scripts
npm ci --prefix services/network --ignore-scripts
npm test --prefix services/network
```

The default tests exercise migration, upgrade from version 002 with preserved sessions and direct conversations, and persistence with embedded PostgreSQL (PGlite) in temporary directories. CI also runs the same tests against PostgreSQL 17 with a connection pool. To use an existing loopback-only disposable PostgreSQL test database, supply its URL in the `ORBIT_TEST_DATABASE_URL` environment variable. The tests create and drop one uniquely named schema apiece, never existing schemas. Never use a production connection.

## Internal contract

The future authenticated service must derive the principal from a verified session and device. Do not construct it from a request body. The core verifies that the device belongs to the account and has not been revoked, then locks the room and checks current active membership. Do not mutate these tables through uncoordinated requests.

| Method | Inputs beyond the trusted principal | Result |
| --- | --- | --- |
| send | room, rev, clientId, envelope, optional reply | event and duplicate flag |
| sync | room, optional after and limit | rev, floor, events, next, receipts, more |
| read | room, rev, through | monotonic receipt |
| remove | room, rev, member | next revision and closed state |

Rooms serialize mutations on a row lock. The event and cursor update commit together. Idempotency uses the sender and client ID, with matching device, room, revision, reply and envelope required. A conflict does not consume a sequence. The caller must persist sync pages and cursors together. A new member begins after their join floor. A removed member loses subsequent access. Existing shared group semantics remain as in the lab. Group closure occurs when fewer than three active members remain.

The envelope is bounded, opaque base64url. No cryptographic authenticity or confidentiality follows from this representation. Tests use synthetic packets. The schema has a device-revocation field and membership revision, but neither models physical-device proof, a complete trust service or committed MLS group epochs. Do not enable real chat using this core until a reviewed MLS design binds the sender, room and revision to authenticated packets, gates sends during rekey, and verifies recovery.

## Session boundary

Migration 002 adds hashed access and refresh tokens. An internal provider adapter may issue a session only after verification of issuer, subject and physical device. The module looks up the registered device under that account. It does not perform provider verification or device proof itself.

The authenticated delivery entry resolves the opaque access token inside the same transaction as room authorization. Access is valid for ten minutes at most. Refresh rotates both tokens within an absolute 24-hour family lifetime. Reused refresh tokens terminate the family, and revoked devices fail both access and rotation. Logout terminates the family. Tokens are generated on the server and stored as hashes. API rate limits, expiry pruning, managed identity and the secure client storage policy remain to be built.

The direct `delivery(database)` entry is an internal storage interface for testing and must never be routed directly from an HTTP request. Use the session-bound entry only after completing the provider and device proof gates.

## Relationship and room boundary

Migration 003 adds single-use hashed invitations, friendship pairs, directional blocks, invitation invalidation and direct-thread mappings. The authenticated session entry can issue/accept an invite, block/unblock, create a direct or group room, and list current rooms. The same friend invitation and shared-group policy as the USB lab is applied. The old direct room is permanently retired on block. The small pilot serializes graph mutations with a database advisory lock. Delivery is serialized per room. Future load tests must determine a finer-grained graph lock strategy.

A direct chat opens under a unique sorted friendship pair. Concurrent requests from either side converge on one room. Group creation needs an existing friendship with each invitee, and no blocked pair in the selected membership. Owner-only group-add and owner-transfer are now available in the reviewed synthetic extension. All methods are internal until the verified provider and device boundary is available.

## Dart / service v1 contract

The transport-independent dispatcher in `rpc.mjs` accepts exactly `{version, op, data}` and an opaque access token from the synthetic HTTP transport. It returns a status and a versioned result or stable error. Unknown operations and versions are rejected. Internal SQL errors are replaced with a generic error. Token issuance is absent from the dispatcher.

`packages/network_dart/lib/client.dart` is a separate transport-neutral Dart adapter. It validates version, session continuity, sync cursor and contiguous room events. It is not mounted into either Android build. The integration test binds a disposable HTTP listener to loopback, issues two synthetic sessions internally and runs two Dart clients through actual session and PostgreSQL operations. No public server or real content is included. With Dart 3.10.7 on PATH:

```sh
ORBIT_DART_CONTRACT=1 npm test --prefix services/network
dart analyze packages/network_dart
```

Without the environment flag the Dart scenario is explicitly skipped. Both network CI jobs enable it.

## Remaining network work

- Production transport, managed provider and device verification, expiry pruning, rate and resource limits. Synthetic refresh/logout and friend/group operations are now available.
- Real device registration, encrypted stores and interoperable MLS with independently reviewed libraries. Membership changes must retire the correct encryption keys before further sends.
- Versioned API contracts for Dart/web, live authenticated notifications, Redis fan-out and durable deadline worker.
- Connected edit/delete UI, attachment lifecycle, push tokens, rate limits, retention, privacy review, backup/restore and deployment rehearsal.

Migrations 001 through 009 run in an isolated schema. It is not a migration of the fixture database. Keep the existing local lab running on its own database. Snapshot staging before schema upgrades and rehearse restoration before accepting real data.

## Reviewed takeover extension (synthetic lab only)

The HTTP adapter now binds only numeric loopback addresses (127.0.0.1 or ::1).
It does not expose signup, provider login, or session issuance. Both RPC and
refresh reject remote/browser-origin traffic, redirects and non-JSON or
oversized bodies; the Dart adapter uses a direct bounded request. The former
remote opt-in is intentionally removed. Do not tunnel this listener. The
two-client Dart contract test now runs through the actual HTTP adapter.
No production rate-limit, TLS, provider proof or encrypted local storage
is implied by these checks.

Ordered `edit` and `delete` events accept room, revision, stable clientId and
target; edits also carry an envelope. Only the original author can amend a
visible message. Duplicate retries preserve the original acknowledgement;
new edits/deletes or replies to a tombstoned message are rejected. Sync uses
`kind: "hidden"` with only room, seq and rev when an amendment targets
pre-join history. A reply to pre-join history has its reference hidden.
The client must advance the cursor for hidden events without rendering them.
An immutable envelope and tombstone are not physical erasure or E2EE.

Group add/transfer is owner-only, with a 32-member limit, current revision,
friend/block checks and a fresh join floor on re-add. Existing room rules
are preserved.

Polls (B05 prototype) require a client-generated poll UUID, room revision,
two to eight distinct options, and optionally a future UTC millisecond
deadline; retries yield one poll. All polling requires open group membership
under the room lock. A roster change retires the old poll, including votes,
rather than exposing its history to new members. This conservative prototype
does not yet support a continuing poll after voter removal, conversion into a
meetup or Social Battery. Poll question/options are synthetic plaintext.
Reminder calculation is a pure function, not a durable scheduler. It checks
plan/recipient identity, revision, eligibility and the dispatch window;
real dispatch still needs persistent deduplication and OS integration.

Migrations 004–006 extend the isolated network schema, not the USB lab.
Existing events default to message. Legacy experimental polls without a
recorded revision are retired. Restore from a pre-upgrade snapshot into a
disposable instance to roll back; older source cannot safely interpret newer
event kinds. Never migrate production or persist user content before review.

### A03 device-management slice

Migration 007 adds an optional display label to the existing device rows.
The authenticated v1 operations are `devices { }`, `device_rename {id,label}`
and `device_revoke {id}`. The acting identity is resolved from the token
inside the transaction; only devices belonging to that account can be
listed or mutated. Revocation is irreversible in this prototype, repeat
revocations return the same timestamp, and all access/refresh families for
the device become unusable. Self-revocation also ends access. Revoked
records remain visible to another active device of the same account.
Live provider enrollment, recovery, encryption-device verification,
protected client storage and authentication UI are not implemented.

### A02 isolated backup/restore drill

On the PostgreSQL server CI job, the automated backup test creates a randomly
named source schema and distinct disposable restore database. It seeds
synthetic test identities, sends one message, rotates a session, renames a
device and revokes another. PostgreSQL 17's own `pg_dump` and `pg_restore`
perform a custom-format schema backup and restore inside the service
container. The restored service must deduplicate a retry, preserve the
message, session rotation, device label and revocation, and accept a new
message without modifying the original database. The fixture drops only
its generated schema/database at teardown.

The backup test is skipped on embedded PostgreSQL and intentionally refuses
any configuration other than the disposable CI database/container. It is
not a production command or disaster-recovery certification. For a future
approved staging migration: provision an isolated restore environment,
take an encrypted backup with access limited to the owner, validate schema
and event/session counts, run smoke and revocation checks, and restore into
a separate database to rehearse rollback. Cut over only with explicit owner
approval, and revoke affected sessions/rotate credentials if restoring a
snapshot older than a security change. Retain and delete backups according
to an approved retention policy. Never commit snapshots, tokens or secrets.

### A03 internal sign-in ceremony

Migration 008 retains one public-key thumbprint per device, including revoked
devices. The internal enrollment module uses the existing OIDC provider
with PKCE S256, state, nonce, verified email and signature checks. Configuration
comes from the server (OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and
a fixed HTTPS OIDC_REDIRECT_URI). Tests explicitly use a simulated provider
and locally generated keys. Never accept fixture mode from request data.

The initiating client supplies a P-256 public key in base64url DER SPKI.
Only the authorization URL goes to the external browser. Keep the handle
private in the initiating app. Finish once with that handle, the callback
URL from the verified app link and a base64url DER SHA256withECDSA signature
over the UTF-8 challenge. Server-side state expires after five minutes,
allows at most 256 pending operations and is lost on restart. Do not log
these inputs. Account identity is always the provider issuer and subject.

A first enrollment creates one account and one device under a transaction
lock. Further sessions require that same active key. Additional devices require
a separate signed approval by an existing trusted device and a signed claim
by the candidate key; legacy accounts and lost-device recovery fail closed.
This proves signing-key possession only. Android Keystore integration,
attestation, browser/app-link binding, passkeys, live provider validation,
rate limits and reviewed MLS remain open. A separate explicitly enabled
[synthetic loopback enrollment lab](../../docs/ADDA_DEVICE_APPROVAL.md) tests
HTTP compatibility. The normal network listener exposes no sign-in endpoint.

### A04 and A06 reconnect contract

The authenticated scope operation takes no fields and returns accountId,
deviceId and sessionId. This identifier is stable across refresh, changes
on fresh login and grants no access. The Dart outbox stores up to 100
pending packets per scope. Use one owner per scope, await writes, close
old clients on session changes and purge on confirmed logout/revocation.
Open the replacement after rotation. Each send keeps the same clientId,
room, revision and body. An ambiguous send is safe to retry. A membership
change stops replay for review. An ambiguous refresh is never auto-retried.
Only tests implement PacketStore, using temporary synthetic files. Android
encrypted persistence, automatic purge and background replay remain open.

Sync includes current active-member receipts, capped at the returned next
cursor and above both join floors, even on pages with no new events. Replace
the displayed receipt snapshot on a current page. Migration 009 adds
ordered heart and unheart events. Use the heart operation with room, rev,
clientId, target (a visible, undeleted message ID) and boolean active.
Apply events in sequence order. Last action per target and sender wins.
Ignore hidden events while advancing the cursor. A delete removes the
target and its reactions from the view. Do not reapply an older retry
acknowledgement as a new action. Older clients cannot render these events.
All content and metadata remain synthetic pending CP02.
