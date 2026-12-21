# Alpha 1 network delivery foundation

This is an internal database module for the next stage of ORBIT. It is separate from the local SQLite / USB rehearsal. It has no HTTP server, authentication provider or network Android client. Internal access and refresh sessions are implemented. It must never be exposed as an API until a server-side principal boundary and the CP02 encryption gate are implemented.

## Run tests

From the root with Node 24:

```sh
npm ci --prefix services/network --ignore-scripts
npm test --prefix services/network
```

The default tests exercise migration, upgrade from version 002 with preserved sessions and direct conversations, and persistence with embedded PostgreSQL (PGlite) in temporary directories. CI also runs the same tests against PostgreSQL 17 with a connection pool. To use an existing loopback-only disposable PostgreSQL test database, supply its URL in the `ORBIT_TEST_DATABASE_URL` environment variable. The tests create and drop one uniquely named schema apiece, never existing schemas. Never use a production connection.

## Internal contract

The future authenticated service must derive the principal from a verified session and device. Do not construct it from a request body. The core verifies that the device belongs to the account and has not been revoked, then locks the room and checks current active membership. Do not mutate these tables through uncoordinated requests.

| Method | Inputs beyond the trusted principal | Result |
| --- | --- | --- |
| send | room, rev, clientId, envelope, optional reply | event and duplicate flag |
| sync | room, optional after and limit | rev, floor, events, next, more |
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

A direct chat opens under a unique sorted friendship pair. Concurrent requests from either side converge on one room. Group creation needs an existing friendship with each invitee, and no blocked pair in the selected membership. This stage has no group-add or owner-transfer flow. All methods are internal until the verified provider and device boundary is available.

## Dart / service v1 contract

The transport-independent dispatcher in `rpc.mjs` accepts exactly `{version, op, data}` and an opaque access token from the future transport. It returns a status and a versioned result or stable error. Unknown operations and versions are rejected. Internal SQL errors are replaced with a generic error. Token issuance is absent from the dispatcher.

`packages/network_dart/lib/client.dart` is a separate transport-neutral Dart adapter. It validates version, session continuity, sync cursor and contiguous room events. It is not mounted into either Android build. The integration test binds a disposable HTTP listener to loopback, issues two synthetic sessions internally and runs two Dart clients through actual session and PostgreSQL operations. No public server or real content is included. With Dart 3.10.7 on PATH:

```sh
ORBIT_DART_CONTRACT=1 npm test --prefix services/network
dart analyze packages/network_dart
```

Without the environment flag the Dart scenario is explicitly skipped. Both network CI jobs enable it.

## Remaining network work

- NestJS transport, managed provider and device verification, refresh and logout endpoints, expiry pruning, expose the internal friend and room operations through the authenticated transport, add group members and transfer ownership.
- Real device registration, encrypted stores and interoperable MLS with independently reviewed libraries. Membership changes must retire the correct encryption keys before further sends.
- Versioned API contracts for Dart/web, live authenticated notifications, Redis fan-out and durable deadline worker.
- Edit/delete, attachment lifecycle, push tokens, rate limits, retention, privacy review, backup/restore and deployment rehearsal.

Migrations 001 through 003 are additive in an isolated schema. It is not a migration of the fixture database. Keep the existing local lab running on its own database. Snapshot staging before schema upgrades and rehearse restoration before accepting real data.
