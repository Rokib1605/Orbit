# Alpha 1 network delivery foundation

This is an internal database module for the next stage of ORBIT. It is separate from the local SQLite / USB rehearsal. It has no HTTP server, authentication provider or network Android client. It must never be exposed as an API until a server-side principal boundary and the CP02 encryption gate are implemented.

## Run tests

From the root with Node 24:

```sh
npm ci --prefix services/network --ignore-scripts
npm test --prefix services/network
```

The default tests exercise migration and persistence with embedded PostgreSQL (PGlite) in temporary directories. CI also runs the same tests against PostgreSQL 17 with a connection pool. To use an existing loopback-only disposable PostgreSQL test database, supply its URL in the `ORBIT_TEST_DATABASE_URL` environment variable. The tests create and drop one uniquely named schema apiece, never existing schemas. Never use a production connection.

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

## Remaining network work

- NestJS transport, verified account sessions, durable refresh and revocation, friend invitations, block enforcement, room creation and adding members.
- Real device registration, encrypted stores and interoperable MLS with independently reviewed libraries. Membership changes must retire the correct encryption keys before further sends.
- Versioned API contracts for Dart/web, live authenticated notifications, Redis fan-out and durable deadline worker.
- Edit/delete, attachment lifecycle, push tokens, rate limits, retention, privacy review, backup/restore and deployment rehearsal.

Migration 001 is additive in an isolated schema. It is not a migration of the fixture database. Keep the existing local lab running on its own database. Snapshot staging before schema upgrades and rehearse restoration before accepting real data.
